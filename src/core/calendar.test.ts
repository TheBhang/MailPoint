import { describe, expect, it } from 'vitest'
import { occurrences, parseIcs } from './calendar'
import { Store } from './store'

const at = (y: number, m: number, d: number, h = 9) => +new Date(y, m - 1, d, h)
const event = (p = {}) => ({ id: 'e', title: 'E', start: at(2020, 1, 31), end: at(2020, 1, 31, 10), notes: '', color: '#fff', ...p })
const days = (e: object, a: number, b: number) => occurrences([event(e)], a, b).map(x => new Date(x.start).toLocaleDateString('cs-CZ'))

describe('Kalendář', () => {
  it('opakuje události i po letech a přes změnu času', () => {
    expect(days({ repeat: 'month' }, at(2026, 3, 1), at(2026, 6, 1))).toEqual(['31. 3. 2026', '31. 5. 2026'])
    expect(days({ repeat: 'day' }, at(2026, 3, 28, 0), at(2026, 3, 31, 0))).toHaveLength(3)
    expect(occurrences([event({ repeat: 'day' })], at(2026, 7, 1, 0), at(2026, 7, 2, 0)).map(x => new Date(x.start).getHours())).toEqual([9])
    expect(days({ repeat: 'week' }, at(2026, 12, 1), at(2027, 1, 1))).toHaveLength(4)
    expect(days({ start: at(2024, 2, 29), end: at(2024, 2, 29, 10), repeat: 'year' }, at(2025, 1, 1), at(2029, 1, 1))).toEqual(['29. 2. 2028'])
    expect(days({ repeat: 'day', until: at(2020, 2, 2) }, at(2020, 1, 30), at(2020, 3, 1))).toHaveLength(3)
  })
  it('načte .ics a složité opakování ohlásí', () => {
    const { events, skipped } = parseIcs(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:1', 'SUMMARY:Oběd\\, velmi', ' dlouhý', 'DTSTART;TZID="Europe/Prague":20261224T120000', 'DTEND;TZID=Europe/Prague:20261224T130000', 'BEGIN:VALARM', 'DESCRIPTION:ne', 'END:VALARM', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:2', 'SUMMARY:Svátek', 'DTSTART;VALUE=DATE:20261225', 'RRULE:FREQ=YEARLY', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:3', 'DTSTART:20261224T120000Z', 'RRULE:FREQ=MONTHLY;BYDAY=2MO', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'))
    expect(skipped).toBe(1); expect(events.map(e => [e.title, e.start, e.allDay, e.repeat])).toEqual([['Oběd, velmidlouhý', at(2026, 12, 24, 12), undefined, undefined], ['Svátek', at(2026, 12, 25, 0), true, 'year']])
    expect(events[0].notes).toBe(''); expect(events[1].end - events[1].start).toBe(86_400_000)
  })
  it('připomene událost i úkol právě jednou', () => {
    const s = new Store(), got: string[] = [], now = Date.now(); s.remind = t => got.push(t)
    s.change({ events: [event({ title: 'Schůzka', start: now + 20 * 60_000, end: now + 30 * 60_000, remind: 15 })], tasks: [{ id: 't', title: 'Úkol', done: false, due: now + 60_000 }] })
    s.checkReminders(now + 30_000); expect(got).toEqual([]); s.checkReminders(now + 6 * 60_000); s.checkReminders(now + 7 * 60_000)
    expect(got).toEqual(['Schůzka', 'Úkol: Úkol'])
  })
})
