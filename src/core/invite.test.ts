import { describe, expect, it } from 'vitest'
import { eventKey, inviteIcs, occurrences, parseIcs, parseInvite, patchIcs, replyIcs, restart, toIcs } from './calendar'
import { parseContacts, toVcf } from './contacts'
import { Store } from './store'
import type { CalendarEvent } from './types'

const cal = (...l: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...l, 'END:VCALENDAR', ''].join('\r\n'), ev = (...l: string[]) => ['BEGIN:VEVENT', 'UID:u1', 'SUMMARY:Test', ...l, 'END:VEVENT']
const d = (m: number, day: number, h = 0, y = 2027) => +new Date(y, m - 1, day, h), days = (e: CalendarEvent, from: number, to: number) => occurrences([e], from, to).map(x => { const t = new Date(x.start); return `${t.getDate()}.${t.getMonth() + 1}.` })
const base: CalendarEvent = { id: 'x', title: 'Řada', start: d(1, 5, 10), end: d(1, 5, 11), notes: '', color: '#4c8df6' }

describe('Opakování', () => {
  it('ob týden ve více dnech, s vynecháním a počtem', () => {
    const e: CalendarEvent = { ...base, repeat: 'week', every: 2, days: [2, 4], skip: [d(1, 7, 10)], count: 5 }
    expect(days(e, d(1, 1), d(3, 1))).toEqual(['5.1.', '19.1.', '21.1.', '2.2.']); expect(days(e, d(2, 1), d(2, 28))).toEqual(['2.2.'])
  })
  it('druhé úterý a poslední pátek v měsíci', () => {
    expect(days({ ...base, start: d(1, 12, 10), end: d(1, 12, 11), repeat: 'month', nth: 2 }, d(2, 1), d(5, 1))).toEqual(['9.2.', '9.3.', '13.4.'])
    expect(days({ ...base, start: d(1, 29, 10), end: d(1, 29, 11), repeat: 'month', nth: -1 }, d(2, 1), d(5, 1))).toEqual(['26.2.', '26.3.', '30.4.'])
  })
  it('zápis a čtení se shodují i přes změnu času', () => {
    const list: CalendarEvent[] = [
      { ...base, repeat: 'week', days: [2, 4], every: 3, until: d(12, 31), skip: [d(1, 7, 10)] }, { ...base, id: 'm', repeat: 'month', nth: 1, count: 7, remind: 0 }, { ...base, id: 'y', repeat: 'year', nth: 1 },
      { ...base, id: 'a', allDay: true, start: d(3, 27), end: d(3, 29), repeat: 'year', skip: [d(3, 27, 0, 2028)], until: d(3, 27, 0, 2031) }, { ...base, id: 'p', place: 'Brno; sál, 2', notes: 'řádek\nzpětné \\ lomítko', remind: 45 },
    ]
    const back = parseIcs(toIcs(list)); expect(back.skipped).toBe(0); expect(back.events.map(eventKey)).toEqual(list.map(eventKey))
    expect(toIcs(list).split('\r\n').every(l => new TextEncoder().encode(l).length <= 75)).toBe(true)
  })
  it('časové pásmo, trvání a upozornění', () => {
    const e = parseIcs(cal(...ev('DTSTART;TZID=America/New_York:20270110T090000', 'DURATION:PT1H30M', 'BEGIN:VALARM', 'TRIGGER:-P1D', 'END:VALARM'))).events[0]
    expect(e.start).toBe(Date.UTC(2027, 0, 10, 14)); expect(e.end - e.start).toBe(5_400_000); expect(e.remind).toBe(1440)
    expect(parseIcs(cal(...ev('DTSTART;TZID=Central Europe Standard Time:20270710T090000'))).events[0].start).toBe(Date.UTC(2027, 6, 10, 7))
  })
  it('posun řady vezme s sebou dny i vynechané výskyty', () => {
    const e = restart({ ...base, repeat: 'week', days: [2, 4], skip: [d(1, 7, 10)] }, d(1, 6, 12), d(1, 6, 13))
    expect(e.days).toEqual([3, 5]); expect(e.skip).toEqual([d(1, 8, 12)])
  })
  it('upravený a zrušený výskyt', () => {
    const text = cal(...ev('DTSTART:20270105T090000Z', 'DTEND:20270105T100000Z', 'RRULE:FREQ=WEEKLY'), ...ev('RECURRENCE-ID:20270112T090000Z', 'DTSTART:20270113T150000Z', 'DTEND:20270113T160000Z', 'X-CIZI:1'), ...ev('RECURRENCE-ID:20270119T090000Z', 'STATUS:CANCELLED', 'DTSTART:20270119T090000Z'))
    const { events } = parseIcs(text); expect(events).toHaveLength(2)
    expect(occurrences(events, d(1, 1), d(1, 31)).map(e => new Date(e.start).toISOString().slice(5, 13))).toEqual(['01-05T09', '01-13T15', '01-26T09'])
    // Úprava jen hlavní události nechá výjimku tak, jak je; smazaná výjimka zmizí.
    const next = patchIcs(text, events.map(e => e.repeat ? { ...e, title: 'Nový' } : e)); expect(next).toContain('X-CIZI:1'); expect(parseIcs(next).events.map(e => e.title)).toEqual(['Nový', 'Test'])
  })
})
describe('Pozvánky', () => {
  const text = cal('METHOD:REQUEST', ...ev('DTSTART;TZID=Europe/Prague:20270110T090000', 'DTEND;TZID=Europe/Prague:20270110T100000', 'ORGANIZER;CN="Novák, Petr":mailto:Petr@x.example', 'ATTENDEE;PARTSTAT=NEEDS-ACTION;CN=Eva:mailto:eva@x.example', 'SEQUENCE:2'))
  it('přečte pořadatele a složí odpověď', () => {
    const i = parseInvite(text)!; expect([i.method, i.organizer!.name, i.organizer!.address, i.people[0].status]).toEqual(['REQUEST', 'Novák, Petr', 'petr@x.example', 'NEEDS-ACTION'])
    const r = replyIcs(text, { address: 'eva@x.example', name: 'Eva "E"\r\nBCC: zly' }, 'TENTATIVE'), back = parseInvite(r)!
    expect(back.method).toBe('REPLY'); expect(back.people).toEqual([{ address: 'eva@x.example', name: 'Eva EBCC: zly', status: 'TENTATIVE' }]); expect(back.uid).toBe('u1'); expect(r).toContain('SEQUENCE:2'); expect(r.match(/ATTENDEE/g)).toHaveLength(1)
  })
  it('zrušení a obyčejný soubor', () => {
    expect(parseInvite(cal('METHOD:CANCEL', ...ev('DTSTART:20270110T090000Z')))!.method).toBe('CANCEL'); expect(parseInvite(cal(...ev('DTSTART:20270110T090000Z')))!.method).toBe('PUBLISH'); expect(parseInvite('nic')).toBeUndefined()
  })
})
describe('Pravidla a skupiny', () => {
  it('výjimka zprávu z pravidla vyřadí', () => {
    const s = new Store(), m = s.data.messages.filter(x => x.folder === 'inbox').slice(0, 2), hit = (r: object) => { s.data = { ...s.data, messages: s.data.messages.map(x => ({ ...x, flagged: false })), rules: [{ id: 'r', name: '', enabled: true, field: 'sender', contains: `nikdo; ${m[0].fromAddress}`, markRead: false, flag: true, ...r }] }; s.applyRulesToInbox(); return s.message(m[0].id)!.flagged }
    expect(hit({})).toBe(true); expect(hit({ not: '' })).toBe(true); expect(hit({ notField: 'subject', not: m[0].subject })).toBe(false); expect(hit({ field: 'to', contains: 'zzz' })).toBe(false)
  })
  it('skupiny projdou vizitkou a dají adresy', () => {
    const s = new Store(); s.change({ people: [] }); s.importPeople(parseContacts(toVcf([{ id: '1', name: 'Eva', emails: ['eva@x.example', 'e2@x.example'], groups: ['Rodina', 'Práce, Brno'] }, { id: '2', name: 'Jan', emails: ['jan@x.example'], groups: ['Rodina'] }])))
    expect(s.groups).toEqual(['Práce, Brno', 'Rodina']); expect(s.members('Rodina')).toEqual(['eva@x.example', 'jan@x.example'])
  })
})
describe('Jeden výskyt a hosté', () => {
  const at = d(1, 12, 10), row = (p: Partial<CalendarEvent> = {}): CalendarEvent => ({ ...base, id: 'r', uid: 'r', repeat: 'week', ...p })
  it('úprava jednoho výskytu nechá řadu být', () => {
    const s = new Store(); s.change({ events: [row({ uid: undefined })] }); s.saveOne('r', at, { title: 'Jinak', start: at + 3_600_000, end: at + 7_200_000 })
    expect(occurrences(s.data.events, d(1, 1), d(1, 25)).map(e => [e.title, new Date(e.start).getDate(), new Date(e.start).getHours()])).toEqual([['Řada', 5, 10], ['Jinak', 12, 11], ['Řada', 19, 10]])
    const back = parseIcs(toIcs(s.data.events)).events; expect(occurrences(back, d(1, 1), d(1, 25)).map(e => e.start)).toEqual(occurrences(s.data.events, d(1, 1), d(1, 25)).map(e => e.start))
  })
  it('smazání upraveného výskytu se na serveru nevrátí', () => {
    const r = row({ skip: [at] }), one: CalendarEvent = { ...base, id: 'o', uid: 'r', at, title: 'Jinak', start: at, end: at + 1 }, raw = toIcs([r, one]); expect(raw).not.toContain('EXDATE')
    const next = patchIcs(raw, [r]); expect(next).toContain('EXDATE'); expect(next).not.toContain('Jinak'); expect(occurrences(parseIcs(next).events, d(1, 1), d(1, 25))).toHaveLength(2)
  })
  it('pozvánka, změna a odpověď hosta', async () => {
    const s = new Store(), sent: any[] = []; s.backend = { kind: 'web', print: () => {}, saveAttachment: async () => ({ name: '' }), call: async (m: string, p: any) => { if (m === 'mail.send') sent.push(p); return undefined as any } }
    const g = { address: 'petr@x.example', name: 'Petr' }, get = () => s.data.events.find(e => e.id === 'x')!
    await s.saveWithGuests({ ...base, guests: [g], host: s.data.accounts[0].id })
    expect(sent[0].to).toBe('petr@x.example'); const i = parseInvite(sent[0].calendar)!; expect([i.method, i.uid, i.people[0].address, i.organizer!.address]).toEqual(['REQUEST', 'x', g.address, s.data.accounts[0].address])
    const reply = parseInvite(replyIcs(sent[0].calendar, g, 'ACCEPTED'))!, m = s.data.messages[0]
    s.guestAnswered({ ...m, fromAddress: 'zly@x.example' }, reply); expect(get().guests![0].status).toBeUndefined()
    s.guestAnswered({ ...m, fromAddress: 'Petr@x.example' }, reply); expect(get().guests![0].status).toBe('ACCEPTED')
    await s.saveWithGuests({ ...get(), guests: [...get().guests!, { address: 'eva@x.example' }] }); expect(sent).toHaveLength(2); expect(sent[1].to).toBe('eva@x.example')
    await s.saveWithGuests({ ...get(), start: base.start + 1000 }); expect(sent[2].subject).toContain('Změna'); expect(sent[2].calendar).toContain('SEQUENCE:1')
    await s.saveWithGuests({ ...get(), guests: [g] }); expect([sent[3].to, parseInvite(sent[3].calendar)!.method]).toEqual(['eva@x.example', 'CANCEL'])
    await s.cancelWithGuests(get()); expect(sent[4].calendar).toContain('SEQUENCE:3'); expect(s.data.events.some(e => e.id === 'x')).toBe(false)
  })
  it('změna a zrušení jednoho termínu dojde hostům', async () => {
    const s = new Store(), sent: any[] = []; s.backend = { kind: 'web', print: () => {}, saveAttachment: async () => ({ name: '' }), call: async (m: string, p: any) => { if (m === 'mail.send') sent.push(p); return undefined as any } }
    const b = row({ guests: [{ address: 'petr@x.example', status: 'ACCEPTED' }], host: s.data.accounts[0].id }), get = () => s.data.events.find(e => e.id === 'r')!; s.change({ events: [b] })
    await s.saveOneWithGuests(b, at, { ...b, start: at, end: at + b.end - b.start, repeat: undefined, color: '#000000' }); expect(sent).toHaveLength(0)
    s.change({ events: [b] }); await s.saveOneWithGuests(b, at, { ...b, start: at + 3_600_000, end: at + 7_200_000, repeat: undefined })
    const i = parseInvite(sent[0].calendar)!; expect([i.method, i.uid, i.event!.at, i.event!.start, i.event!.repeat]).toEqual(['REQUEST', 'r', at, at + 3_600_000, undefined])
    s.guestAnswered({ ...s.data.messages[0], fromAddress: 'petr@x.example' }, parseInvite(replyIcs(sent[0].calendar, { address: 'petr@x.example', name: 'Petr' }, 'DECLINED'))!)
    expect([s.data.events.find(e => e.at === at)!.guests![0].status, get().guests![0].status]).toEqual(['DECLINED', 'ACCEPTED'])
    const next = d(1, 19, 10); await s.skipOneWithGuests(get(), next); const c = parseInvite(sent[1].calendar)!; expect([c.method, sent[1].calendar.includes('RECURRENCE-ID')]).toEqual(['CANCEL', true]); expect(get().skip).toEqual([at, next])
  })
  it('přijatá změna a zrušení jednoho termínu nahradí původní', () => {
    const s = new Store(), me = { address: 'a@b.example', name: 'A' }, g = [{ address: 'c@d.example' }], list = () => occurrences(s.data.events, d(1, 1), d(1, 25)).map(e => e.start); s.change({ events: [] })
    s.importInvite(inviteIcs(row(), me, g, 'REQUEST')); expect(list()).toEqual([d(1, 5, 10), at, d(1, 19, 10)])
    const one = { ...row({ repeat: undefined, at }), start: at + 3_600_000, end: at + 7_200_000 }
    s.importInvite(inviteIcs(one, me, g, 'REQUEST')); expect(list()).toEqual([d(1, 5, 10), at + 3_600_000, d(1, 19, 10)])
    s.importInvite(inviteIcs(one, me, g, 'CANCEL')); expect(list()).toEqual([d(1, 5, 10), d(1, 19, 10)])
    expect(s.importInvite(inviteIcs({ ...one, at: d(1, 19, 10) }, me, g, 'CANCEL'))).toContain('zmizel'); expect(list()).toEqual([d(1, 5, 10)])
  })
  it('kalendář pozvánky nenese upozornění a drží délku řádků', () => { const t = inviteIcs({ ...base, repeat: 'week', remind: 5 }, { address: 'a@b.example', name: 'A "B"' }, [{ address: 'c@d.example' }], 'REQUEST'); expect(t).not.toContain('VALARM'); expect(parseIcs(t).events[0].repeat).toBe('week') })
})
