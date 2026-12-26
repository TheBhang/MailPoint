import { describe, expect, it } from 'vitest'
import { eventKey, occurrences, parseIcs, parseInvite, patchIcs, replyIcs, restart, toIcs } from './calendar'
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
