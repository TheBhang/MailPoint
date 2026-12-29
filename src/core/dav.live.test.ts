import { beforeAll, describe, expect, it } from 'vitest'
import { eventKey, parseIcs } from './calendar'
import { syncRemote, type Host } from './dav'
import type { CalendarEvent, MailData, Person, Remote } from './types'

// Spouští se přes scripts/test-dav.sh; bez serverů se přeskočí.
declare const process: { env: Record<string, string | undefined> }
const { MP_DAV: DAV, MP_WEB: WEB } = process.env
const auth = { authorization: `Basic ${btoa('eva:tajne')}` }

describe.skipIf(!DAV)('Kalendář a kontakty na serveru', () => {
  let call: <T>(m: string, p?: object) => Promise<T>, cal: Remote, book: Remote, todo: Remote
  const device = () => {
    const h = { data: { events: [], people: [], tasks: [], links: [] } as unknown as MailData, toasts: [] as string[], asked: [] as string[], answer: true, change: (p: Partial<MailData>) => { h.data = { ...h.data, ...p } }, toast: (t: string) => { h.toasts.push(t) }, confirm: async (_: string, t: string) => { h.asked.push(t); return h.answer } }
    return h satisfies Host
  }
  const event = (id: string, p: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, title: id, start: +new Date(2027, 0, 5, 10), end: +new Date(2027, 0, 5, 11), notes: '', color: '#123456', cal: cal.id, ...p })
  const titles = (h: Host) => h.data.events.map(e => e.title).sort()
  const raw = async (href: string) => (await fetch(href, { headers: auth })).text()

  beforeAll(async () => {
    const head = { 'content-type': 'application/json', 'x-mailpoint': '1' }
    const cookie = (await fetch(`${WEB}/api/login`, { method: 'POST', headers: head, body: '{"password":"zkusebni-heslo-123"}' })).headers.get('set-cookie')!.split(';')[0]
    call = async (method, params = {}) => { const v = await (await fetch(`${WEB}/api/call`, { method: 'POST', headers: { ...head, cookie }, body: JSON.stringify({ method, params }) })).json(); if (v.error) throw new Error(v.error); return v.result }
    await expect(call('dav.add', { source: { name: 'x', username: 'eva', urls: [DAV] }, password: 'spatne' })).rejects.toThrow('odmítl jméno nebo heslo')
    expect(await call('dav.list')).toEqual([])
    const r = await call<{ id: string; collections: Omit<Remote, 'id' | 'dav' | 'on'>[] }>('dav.add', { source: { name: 'x', username: 'eva', urls: [DAV] }, password: 'tajne' })
    expect(r.collections.map(c => [c.kind, c.name, c.color, c.writable])).toEqual([['events', 'Práce', '#ff8800', true], ['people', 'Lidé', null, true], ['tasks', 'Nákupy', null, true], ['tasks', 'Práce', '#ff8800', true]])
    ;[cal, book, todo] = r.collections.map(c => ({ ...c, id: `${r.id}|${c.href}|${c.kind}`, dav: r.id, on: true }))
  })

  it('přenese událost, úpravu i smazání mezi dvěma počítači', async () => {
    const a = device(), b = device()
    a.change({ events: [event('porada', { place: 'Brno', remind: 30 }), event('tyden', { repeat: 'week', days: [2, 4], skip: [+new Date(2027, 0, 7, 10)] }), event('jen tady', { cal: undefined })] })
    await syncRemote(a, call, cal); await syncRemote(b, call, cal)
    expect(titles(b)).toEqual(['porada', 'tyden']); expect(b.data.events.map(eventKey).sort()).toEqual(a.data.events.filter(e => e.cal).map(eventKey).sort())
    b.change({ events: b.data.events.map(e => e.title === 'porada' ? { ...e, title: 'porada 2' } : e) })
    await syncRemote(b, call, cal); await syncRemote(a, call, cal)
    expect(titles(a)).toEqual(['jen tady', 'porada 2', 'tyden']); expect(a.data.events.find(e => e.title === 'porada 2')!.color).toBe('#123456')
    a.change({ events: a.data.events.filter(e => e.title !== 'porada 2') })
    await syncRemote(a, call, cal); await syncRemote(b, call, cal); expect(titles(b)).toEqual(['tyden'])
    // Nic nového: žádný další zápis.
    const links = JSON.stringify(a.data.links); await syncRemote(a, call, cal); expect(JSON.stringify(a.data.links)).toBe(links)
  })
  it('jeden upravený výskyt patří do souboru své řady', async () => {
    const a = device(), b = device(), t = +new Date(2027, 0, 12, 10), files = async () => (await call<{ changed: { data: string }[] }>('dav.changes', { id: cal.dav, href: cal.href, kind: 'events', known: {} })).changed.filter(x => x.data.includes('UID:serie'))
    a.change({ events: [event('serie', { repeat: 'week', uid: 'serie' })] }); await syncRemote(a, call, cal)
    a.change({ events: [...a.data.events.map(e => ({ ...e, skip: [t] })), event('jednou', { uid: 'serie', at: t, start: t + 3_600_000, end: t + 7_200_000 })] }); await syncRemote(a, call, cal); await syncRemote(b, call, cal)
    expect(await files()).toHaveLength(1); expect(titles(b)).toContain('jednou')
    b.change({ events: b.data.events.filter(e => e.title !== 'jednou') }); await syncRemote(b, call, cal); await syncRemote(a, call, cal)
    expect(titles(a)).not.toContain('jednou'); expect((await files())[0].data).toContain('EXDATE'); expect(a.data.events.find(e => e.title === 'serie')!.skip).toEqual([t])
  })
  it('při úpravě na obou stranách nezahodí nic', async () => {
    const a = device(), b = device()
    a.change({ events: [event('spor')] }); await syncRemote(a, call, cal); await syncRemote(b, call, cal)
    const set = (h: Host, title: string) => h.change({ events: h.data.events.map(e => e.title === 'spor' ? { ...e, title } : e) })
    set(a, 'verze A'); set(b, 'verze B'); await syncRemote(a, call, cal); await syncRemote(b, call, cal)
    expect(titles(b)).toContain('verze A'); expect(titles(b)).toContain('verze B (moje verze)'); expect(b.toasts[0]).toContain('verze B')
  })
  it('zachová údaje, kterým nerozumí', async () => {
    const href = `${cal.href}cizi.ics`, ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jiny//CS', 'BEGIN:VEVENT', 'UID:cizi', 'DTSTAMP:20270101T000000Z', 'DTSTART:20270203T080000Z', 'DTEND:20270203T090000Z', 'SUMMARY:Cizí', 'ORGANIZER:mailto:sef@x.example', 'ATTENDEE;CN=Eva:mailto:eva@x.example', 'X-BARVA:modrá', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
    expect((await fetch(href, { method: 'PUT', headers: { ...auth, 'content-type': 'text/calendar' }, body: ics })).status).toBe(201)
    const a = device(); await syncRemote(a, call, cal); const e = a.data.events.find(e => e.title === 'Cizí')!
    expect(e.color).toBe('#ff8800'); a.change({ events: a.data.events.map(x => x === e ? { ...x, title: 'Moje', start: x.start + 3_600_000, end: x.end + 3_600_000 } : x) }); await syncRemote(a, call, cal)
    const now = await raw(href); for (const x of ['SUMMARY:Moje', 'DTSTART:20270203T090000Z', 'ATTENDEE;CN=Eva', 'X-BARVA:modrá', 'ORGANIZER:']) expect(now).toContain(x)
    expect(now).not.toContain('Cizí'); expect(parseIcs(now).events[0].start).toBe(e.start + 3_600_000)
  })
  it('vypnutí během přenosu nic nezmění ani nesmaže', async () => {
    const a = device(), b = device(); a.change({ events: [event('zůstane')] }); await syncRemote(a, call, cal)
    const off: Host = { get data() { return a.data }, change: p => a.change(p), toast: a.toast, confirm: a.confirm, active: () => false }
    a.change({ events: [] }); await syncRemote(off, call, cal); expect(a.data.events).toEqual([]); await syncRemote(b, call, cal); expect(titles(b)).toContain('zůstane')
  })
  it('hromadné smazání se nejdřív potvrdí', async () => {
    const a = device(), b = device()
    a.change({ events: Array.from({ length: 8 }, (_, i) => event(`hromada ${i}`)) }); await syncRemote(a, call, cal); await syncRemote(b, call, cal)
    const all = titles(b); a.change({ events: [] }); a.answer = false
    await expect(syncRemote(a, call, cal)).rejects.toThrow('potvrzení'); await syncRemote(b, call, cal); expect(titles(b)).toEqual(all)
    a.answer = true; await syncRemote(a, call, cal); b.answer = false
    await expect(syncRemote(b, call, cal)).rejects.toThrow('potvrzení'); expect(titles(b)).toEqual(all)
    b.answer = true; await syncRemote(b, call, cal); expect(titles(b)).toEqual([])
  })
  it('úkoly: přenese splnění, termín i smazání a nechá cizí údaje', async () => {
    const href = `${todo.href}cizi.ics`, ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jiny//CS', 'BEGIN:VTODO', 'UID:cizi-ukol', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Koupit mléko', 'DUE;VALUE=DATE:20270203', 'PRIORITY:1', 'DESCRIPTION:Polotučné', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')
    expect((await fetch(href, { method: 'PUT', headers: { ...auth, 'content-type': 'text/calendar' }, body: ics })).status).toBe(201)
    const a = device(), b = device(), names = (h: Host) => h.data.tasks.map(t => `${t.title}${t.done ? ' x' : ''}`).sort()
    a.change({ tasks: [{ id: 'muj', title: 'Zavolat', done: false, due: +new Date(2027, 1, 1, 9), messageId: 'z', cal: todo.id }, { id: 'jen', title: 'Jen tady', done: false }] })
    await syncRemote(a, call, todo); await syncRemote(b, call, todo)
    expect(names(a)).toEqual(['Jen tady', 'Koupit mléko', 'Zavolat']); expect(names(b)).toEqual(['Koupit mléko', 'Zavolat'])
    b.change({ tasks: b.data.tasks.map(t => ({ ...t, done: true })) }); await syncRemote(b, call, todo); await syncRemote(a, call, todo)
    expect(names(a)).toEqual(['Jen tady', 'Koupit mléko x', 'Zavolat x']); expect(a.data.tasks.find(t => t.title === 'Zavolat')!.messageId).toBe('z')
    const now = await raw(href); for (const x of ['STATUS:COMPLETED', 'PRIORITY:1', 'DESCRIPTION:Polotučné', 'DUE;VALUE=DATE:20270203']) expect(now).toContain(x)
    a.change({ tasks: a.data.tasks.filter(t => t.title !== 'Zavolat') }); await syncRemote(a, call, todo); await syncRemote(b, call, todo); expect(names(b)).toEqual(['Koupit mléko x'])
    const links = JSON.stringify(a.data.links); await syncRemote(a, call, todo); expect(JSON.stringify(a.data.links)).toBe(links)
  })
  it('kontakty: spojí stejného člověka a nechá fotku', async () => {
    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:petr-1', 'FN:Petr Malý', 'N:Malý;Petr;;;', 'EMAIL;TYPE=HOME:petr@x.example', 'item1.EMAIL:prace@x.example', 'item1.X-ABLABEL:Kancelář', 'TEL;TYPE=CELL:+420 111', 'PHOTO;ENCODING=b;TYPE=JPEG:AAAA', 'BDAY:1980-01-01', 'END:VCARD', ''].join('\r\n'), href = `${book.href}petr.vcf`
    await fetch(href, { method: 'PUT', headers: { ...auth, 'content-type': 'text/vcard' }, body: card })
    const a = device(), local: Person = { id: 'm1', name: 'Petr Malý', emails: ['petr@x.example'], note: 'kamarád', groups: ['Rodina'] }
    a.change({ people: [local, { id: 'm2', name: 'Eva Nová', emails: ['eva@x.example'], cal: book.id }] })
    await syncRemote(a, call, book)
    expect(a.data.people!.map(p => p.id).sort()).toEqual(['m1', 'm2'])
    a.change({ people: a.data.people!.map(p => p.id === 'm1' ? { ...p, phone: '+420 222', emails: ['petr@x.example'] } : p) }); await syncRemote(a, call, book)
    const now = await raw(href); for (const x of ['PHOTO;', 'BDAY:', '+420 222', 'NOTE:kamarád', 'CATEGORIES:Rodina', 'EMAIL;TYPE=HOME:petr@x.example']) expect(now).toContain(x)
    for (const x of ['prace@x.example', 'Kancelář', '+420 111']) expect(now).not.toContain(x)
    const b = device(); await syncRemote(b, call, book); expect(b.data.people!.map(p => p.name).sort()).toEqual(['Eva Nová', 'Petr Malý'])
  })
})
