import { describe, expect, it } from 'vitest'
import { summarize } from './assistant'
import { Store, findDate } from './store'

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }

describe('Store', () => {
  it('hledá bez diakritiky a s operátory', () => {
    const s = new Store()
    s.set({ search: 'od:klara predmet:schuzku' }); expect(s.visible).toHaveLength(1)
    s.set({ search: 'má:příloha je:nepřečtené' }); expect(s.visible).toHaveLength(2)
  })
  it('čtená zpráva zůstane v Nepřečtených', () => {
    const s = new Store(); s.set({ view: 'unread' })
    const n = s.visible.length, id = s.visible[0].id
    s.select(id); expect(s.message(id)!.unread).toBe(false); expect(s.visible).toHaveLength(n)
  })
  it('smaže, vybere další a vrátí zpět', () => {
    const s = new Store(), l = s.visible
    s.select(l[1].id); s.trash([l[1].id])
    expect(s.message(l[1].id)!.folder).toBe('trash'); expect(s.ui.selection).toEqual([l[2].id])
    s.undo(); expect(s.message(l[1].id)!.folder).toBe('inbox')
  })
  it('odloží a vrátí jako nepřečtenou', () => {
    const s = new Store(), id = s.visible[3].id, t = Date.now()
    s.snooze([id], t + 60_000); expect(s.visible.some(m => m.id === id)).toBe(false)
    s.wake(t + 30_000); expect(s.message(id)!.snoozedUntil).toBeTruthy()
    s.wake(t + 61_000); expect(s.visible.some(m => m.id === id && m.unread)).toBe(true)
  })
  it('použije pravidla, prázdné přeskočí', () => {
    const s = new Store()
    s.change({ rules: [...s.data.rules, { id: 'x', name: '', enabled: true, field: 'body', contains: ' ', moveTo: 'trash', markRead: false, flag: false }] })
    s.refresh(); const m = s.data.messages.slice(-1)[0]!
    expect(m.folder).toBe('inbox'); expect(m.labelIds).toEqual(['faktury'])
  })
  it('odpoví všem bez vlastní adresy a kontroluje příjemce', () => {
    const s = new Store(), m = { ...s.visible[0] }; m.to += ', dalsi@firma.example'
    s.respond('all', m); const d = s.message(s.ui.composeId)!
    expect([d.to, d.cc]).toEqual([m.fromAddress, 'dalsi@firma.example'])
    s.update([d.id], () => ({ to: 'chyba' })); expect(s.send(d.id)).toBe(false)
    s.update([d.id], () => ({ to: 'a@b.example' })); expect(s.send(d.id)).toBe(true)
    expect(s.message(d.id)!.folder).toBe('sent')
  })
  it('zahodí prázdný koncept, vyplněný nechá', () => {
    const s = new Store(), n = s.data.messages.length
    s.newDraft(); s.closeCompose(); expect(s.data.messages).toHaveLength(n)
    s.newDraft({ subject: 'x' }); s.closeCompose(); expect(s.data.messages).toHaveLength(n + 1)
  })
  it('uloží a načte data', () => {
    const mem = memory(); new Store(mem).addTask('Test')
    expect(new Store(mem).data.tasks.slice(-1)[0]!.title).toBe('Test')
  })
  it('smazání štítku uklidí odkazy', () => {
    const s = new Store(); s.deleteLabel('faktury')
    expect(s.data.messages.some(m => m.labelIds.includes('faktury'))).toBe(false); expect(s.data.rules[0].labelId).toBeUndefined()
  })
  it('výtah vybere podstatné věty', () => {
    expect(summarize(new Store().visible[0]).join(' ')).toContain('do pátku')
  })
  it('hledá podle data a umí slovo vyloučit', () => {
    const s = new Store(), m = { ...s.data.messages[0], fromName: 'Klára', fromAddress: 'k@x.example', to: 'petr@x.example', cc: '', subject: 'Rozpočet', body: 'na léto', date: +new Date(2026, 11, 24, 10) }
    const ok = (q: string) => s.matches(m, q)
    for (const q of ['po:24.12.2026', 'po:2026-12-24', 'pred:25.12.2026', 'komu:petr', '-od:máma', '-kino', 'rozpočet -zima', 'po:2', '-']) expect([q, ok(q)]).toEqual([q, q !== '-'])
    for (const q of ['po:25.12.2026', 'pred:24.12.2026', '-komu:petr', '-od:klára', '-léto', 'rozpočet -petr', '-po:1.12.2026']) expect([q, ok(q)]).toEqual([q, false])
    expect(findDate('24.12.', new Date(2027, 0, 5))).toBe(+new Date(2026, 11, 24)); expect(findDate('31.2.2026')).toBeUndefined()
  })
})
