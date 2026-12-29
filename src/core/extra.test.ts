import { describe, expect, it, vi } from 'vitest'
import type { Backend } from './backend'
import { parseTasks, patchTask, toTask } from './calendar'
import { AWAY, awayFits, batches, splitMail } from './extra'
import { Store } from './store'

const bytes = (s: string) => new TextEncoder().encode(s), text = (d: Uint8Array) => new TextDecoder().decode(d)
describe('Soubory se zprávami', () => {
  it('rozdělí mbox a nenechá se splést větou ve zprávě', () => {
    const box = 'From a@x Mon Dec 1\nSubject: 1\n\nAhoj\nFrom tady dál\n>From psáno\n>>From dvakrát\n\nFrom b@x Mon Dec 2\r\nSubject: 2\r\n\r\nPříliš žluťoučký\r\n\r\n'
    expect(splitMail(bytes(box)).map(text)).toEqual(['Subject: 1\n\nAhoj\nFrom tady dál\nFrom psáno\n>From dvakrát\n', 'Subject: 2\r\n\r\nPříliš žluťoučký\r\n'])
  })
  it('eml nechá beze změny', () => { const e = 'From: a@x\nSubject: 1\n\nx\n\nFrom y\n'; expect(splitMail(bytes(e)).map(text)).toEqual([e]); expect(splitMail(bytes(''))).toEqual([]) })
  it('dávky drží pořadí i velikost', () => { const l = [3, 3, 9, 1, 1].map(n => new Uint8Array(n)); expect(batches(l, 6).map(b => b.map(x => x.length))).toEqual([[3, 3], [9], [1, 1]]); expect(batches(l, 100, 2).map(b => b.length)).toEqual([2, 2, 1]) })
})
describe('Úkoly v souboru', () => {
  it('zapíše a přečte, opakovaný vynechá', () => {
    const t = { id: 'x', uid: 'x', title: 'Koupit, prodat', done: false, due: 1_800_000_000_000 }
    expect(parseTasks(toTask([t]))).toEqual([{ ...t, id: 'ics:x' }])
    expect(parseTasks(toTask([t]).replace('STATUS', 'RRULE:FREQ=DAILY\r\nSTATUS'))).toEqual([])
    const raw = toTask([{ ...t, done: true }]).replace('STATUS', 'PRIORITY:3\r\nSTATUS'), back = patchTask(raw, [{ ...t, due: undefined }])
    expect(back).toContain('PRIORITY:3'); expect(back).not.toMatch(/COMPLETED|DUE/); expect(parseTasks(back)[0].done).toBe(false)
  })
})
describe('Odpověď v nepřítomnosti', () => {
  const T = 1_800_000_000_000, m = { accountId: 'a', fromAddress: 'Petr@x.example', date: T, folder: 'inbox' }, on = { ...AWAY, on: true, since: T }
  it('odpoví jen v zadané době, jednou a ne na spam', () => {
    expect(awayFits(on, m, T + 1)).toBe(true); expect(awayFits({ ...on, on: false }, m, T + 1)).toBe(false)
    expect(awayFits({ ...on, told: { 'petr@x.example': T } }, m, T + 1)).toBe(false); expect(awayFits(on, { ...m, folder: 'spam' }, T + 1)).toBe(false)
    expect(awayFits({ ...on, to: T }, m, T + 1)).toBe(false); expect(awayFits({ ...on, from: T + 9999 }, m, T + 1)).toBe(false)
    expect(awayFits(on, { ...m, date: 1 }, T + 1)).toBe(false); expect(awayFits({ ...on, accounts: ['b'] }, m, T + 1)).toBe(false)
  })
  it('na dvě zprávy od jednoho člověka odejde jedna odpověď', async () => {
    const calls: any[] = [], list: any[] = []; let ids: string[] = [], state: any = null, rev = 0
    const mail = (id: string, from: string) => ({ id, accountId: 'a', folder: 'inbox', fromName: '', fromAddress: from, to: '', cc: '', subject: id, body: '', date: Date.now(), unread: true, flagged: false, attachments: [] })
    const backend = { kind: 'web', print() {}, saveAttachment: async () => ({ name: '' }), call: async (n: string, p: any = {}) => {
      if (n === 'mail.away') calls.push(p.id)
      return ({ 'accounts.list': () => [{ id: 'a', name: '', address: 'me@x.example', color: '' }], 'mail.list': () => structuredClone(list), 'folders.list': () => [], 'mail.sync': () => ({ newIds: ids, errors: [] }), 'mail.away': () => ({ sent: p.id !== 'robot' }),
        'state.get': () => ({ rev, state }), 'state.put': () => { state = p.state; return { rev: ++rev } } } as Record<string, () => any>)[n]?.()
    } } as unknown as Backend
    const s = new Store(); await s.connect(backend); await vi.waitFor(() => { if (s.ui.syncing) throw 0 })
    list.push(mail('0', 'p@x.example')); ids = ['0']; await s.sync(); expect(calls).toEqual([])
    s.setAway({ on: true }); list.push(mail('1', 'p@x.example'), mail('2', 'P@x.example'), mail('robot', 'r@x.example')); ids = ['1', '2', 'robot']; await s.sync()
    await vi.waitFor(() => expect(calls).toEqual(['1', 'robot'])); await vi.waitFor(() => expect(Object.keys(s.away.told)).toEqual(['p@x.example']))
  })
})
