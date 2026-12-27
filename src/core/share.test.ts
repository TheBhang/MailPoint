import { describe, expect, it } from 'vitest'
import { apply, canon, collect, emptyShare, first, join, prune, type Cloud, type Share } from './share'
import type { MailData, Message } from './types'

const msg = (id: string, accountId: string, mid: string, p: Partial<Message> = {}): Message => ({ id, accountId, mid, folder: 'inbox', fromName: '', fromAddress: '', to: '', cc: '', subject: '', body: '', date: 1, unread: false, flagged: false, pinned: false, labelIds: [], attachments: [], ...p })
/** Počítač s vlastními čísly účtu a zpráv. */
class Device {
  data: MailData; share: Share = emptyShare()
  constructor(readonly n: string, mids: string[] = ['jedna', 'dva']) {
    this.data = { accounts: [{ id: `${n}-ucet`, name: 'Práce', address: 'Demo@A.example', color: '#fff' }], messages: mids.map(m => msg(`${n}-${m}`, `${n}-ucet`, `${m}@x`)), labels: [], rules: [], events: [], tasks: [], arrivals: 0 }
  }
  put(p: Partial<MailData>) { this.data = { ...this.data, ...p } }
  msg(mid: string, p: Partial<Message>) { this.put({ messages: this.data.messages.map(m => m.mid === `${mid}@x` ? { ...m, ...p } : m) }) }
  get(mid: string) { return this.data.messages.find(m => m.mid === `${mid}@x`)! }
  start(box: { doc: Cloud }, now = 1000) { const r = first(this.data, box.doc, now); this.put(r.change); this.finish(r.share, box) }
  sync(box: { doc: Cloud }, now: number) { const s = collect(this.data, this.share, now); s.doc = join(s.doc, box.doc); const dirty = s.dirty; this.finish(s, box); return dirty }
  private finish(s: Share, box: { doc: Cloud }) { const r = apply(this.data, s); this.put(r.change); this.share = { ...r.share, dirty: false }; box.doc = JSON.parse(JSON.stringify(join(box.doc, s.doc))) }
}
const pair = () => { const box = { doc: {} as Cloud }, a = new Device('a'), b = new Device('b'); a.start(box); b.start(box); return { box, a, b } }

describe('Synchronizace mezi počítači', () => {
  it('štítky zpráv, odložení, pravidla i odkazy najdou správný účet a zprávu', () => {
    const { box, a, b } = pair()
    a.put({ labels: [{ id: 'l', name: 'Faktury', color: '#111' }], rules: [{ id: 'r', name: 'R', enabled: true, field: 'sender', contains: 'x', labelId: 'l', moveTo: 'a-ucet|x:Práce', markRead: false, flag: false }],
      tasks: [{ id: 't', title: 'Úkol', done: false, messageId: 'a-jedna' }], options: [{ id: 'sign:new:a-ucet', value: 's' }, { id: 'defaultAccount', value: 'a-ucet' }, { id: 'inv:a-dva', value: 'ACCEPTED' }, { id: 'zoom', value: 120 }] })
    a.msg('jedna', { labelIds: ['l'], pinned: true, snoozedUntil: 99 })
    a.sync(box, 2000); b.sync(box, 2001)
    expect(b.get('jedna')).toMatchObject({ id: 'b-jedna', labelIds: ['l'], pinned: true, snoozedUntil: 99 })
    expect(b.data.rules[0].moveTo).toBe('b-ucet|x:Práce'); expect(b.data.tasks[0].messageId).toBe('b-jedna')
    expect(b.data.options).toEqual([{ id: 'sign:new:b-ucet', value: 's' }, { id: 'defaultAccount', value: 'b-ucet' }, { id: 'inv:b-dva', value: 'ACCEPTED' }])
    // Klid: druhé srovnání beze změn nic neposílá.
    expect([a.sync(box, 3000), b.sync(box, 3001), a.sync(box, 3002)]).toEqual([undefined, undefined, undefined].map(() => false))
  })
  it('různé změny se spojí, u stejné položky platí novější a mazání se přenese', () => {
    const { box, a, b } = pair(), task = (id: string, title = id) => ({ id, title, done: false })
    a.put({ tasks: [task('1'), task('2'), task('3')] }); a.sync(box, 2000); b.sync(box, 2001)
    a.put({ tasks: [task('1', 'z A'), task('2')] }); b.put({ tasks: [task('1', 'z B'), task('2'), task('3'), task('4')] })
    a.sync(box, 3000); b.sync(box, 3500); a.sync(box, 3600)
    for (const d of [a, b]) expect(d.data.tasks.map(t => t.title).sort()).toEqual(['2', '4', 'z B'])
    a.msg('jedna', { pinned: true }); a.sync(box, 4000); b.sync(box, 4001); b.msg('jedna', { pinned: false }); b.sync(box, 4002); a.sync(box, 4003); expect(a.get('jedna').pinned).toBe(false)
  })
  it('zpráva, která na druhém počítači není, o štítky nepřijde', () => {
    const { box, a, b } = pair(); b.put({ messages: b.data.messages.filter(m => m.mid !== 'jedna@x') })
    a.msg('jedna', { pinned: true }); a.sync(box, 2000); b.sync(box, 2001); b.sync(box, 2002); a.sync(box, 2003); expect(a.get('jedna').pinned).toBe(true)
    b.put({ messages: [...b.data.messages, msg('b-nova', 'b-ucet', 'jedna@x')] }); b.sync(box, 2004); expect(b.get('jedna').pinned).toBe(true)
    // Znovu stažená zpráva dostane nové číslo a štítky se jí vrátí.
    b.put({ messages: b.data.messages.map(m => m.mid === 'jedna@x' ? msg('b-jina', 'b-ucet', 'jedna@x') : m) }); b.sync(box, 2005); a.sync(box, 2006); expect([a, b].map(d => d.get('jedna').pinned)).toEqual([true, true])
  })
  it('smazaná zpráva ani odebraný účet ostatním nic nezmění', () => {
    const { box, a, b } = pair()
    a.put({ tasks: [{ id: 't', title: 'x', done: false, messageId: 'a-jedna' }], rules: [{ id: 'r', name: 'R', enabled: true, field: 'to', contains: 'x', moveTo: 'a-ucet|x:P', markRead: false, flag: false }] }); a.sync(box, 2000); b.sync(box, 2001)
    a.put({ messages: [], accounts: [] }); a.sync(box, 3000); b.sync(box, 3001)
    expect([b.data.tasks[0].messageId, b.data.rules[0].moveTo]).toEqual(['b-jedna', 'b-ucet|x:P'])
  })
  it('první spojení nezdvojí stejné věci a doplní kontakty', () => {
    const box = { doc: {} as Cloud }, a = new Device('a'), b = new Device('b')
    a.put({ labels: [{ id: 'la', name: 'Faktury', color: '#111' }], signatures: [{ id: 'sa', name: 'P', html: 'x' }], people: [{ id: 'pa', name: 'Eva', emails: ['eva@x.cz'] }], options: [{ id: 'density', value: 'compact' }] }); a.start(box, 1000)
    b.put({ labels: [{ id: 'lb', name: 'faktury', color: '#222' }, { id: 'lc', name: 'Jiné', color: '#333' }], signatures: [{ id: 'sb', name: 'P', html: 'x' }], people: [{ id: 'pb', name: 'Eva', emails: ['eva@x.cz'], phone: '123' }], options: [{ id: 'density', value: 'spacious' }, { id: 'sign:new:b-ucet', value: 'sb' }] })
    b.msg('dva', { labelIds: ['lb'] }); b.start(box, 2000); a.sync(box, 3000)
    for (const d of [a, b]) {
      expect(d.data.labels.map(l => l.id).sort()).toEqual(['la', 'lc']); expect(d.data.signatures).toHaveLength(1); expect(d.get('dva').labelIds).toEqual(['la'])
      expect(d.data.people).toMatchObject([{ id: 'pa', phone: '123' }]); expect(d.data.options!.find(o => o.id === 'density')!.value).toBe('compact'); expect(d.data.options!.find(o => o.id === `sign:new:${d.n}-ucet`)!.value).toBe('sa')
    }
  })
  it('události z připojeného kalendáře se neposílají a místní zoom zůstane', () => {
    const { box, a, b } = pair(), e = { title: 'E', start: 1, end: 2, notes: '', color: '' }
    a.put({ events: [{ ...e, id: 'dav', cal: 'c' }, { ...e, id: 'moje', host: 'a-ucet' }] }); b.put({ options: [{ id: 'zoom', value: 90 }] }); a.sync(box, 2000); b.sync(box, 2001); a.sync(box, 2002)
    expect(b.data.events.map(x => [x.id, x.host])).toEqual([['moje', 'b-ucet']]); expect(a.data.events).toHaveLength(2); expect(b.data.options).toHaveLength(1); expect(a.data.options ?? []).toHaveLength(0)
  })
  it('špatně jdoucí hodiny změnu nezahodí', () => {
    const { box, a, b } = pair(); a.msg('dva', { pinned: true }); a.sync(box, 9_000_000); b.sync(box, 5000); b.msg('dva', { pinned: false }); b.sync(box, 5001); a.sync(box, 5002); expect(a.get('dva').pinned).toBe(false)
  })
  it('slučování nezávisí na pořadí', () => {
    const x: Cloud = { t: { a: [1, 'x'], b: [5, null] } }, y: Cloud = { t: { a: [1, 'y'], b: [4, 'z'] }, u: { c: [1, 1] } }
    expect(canon(join(x, y))).toBe(canon(join(y, x))); expect(join(x, y).t).toEqual({ a: [1, 'y'], b: [5, null] })
    expect(prune({ t: { a: [1, null], b: [1, 'x'] } }).t).toEqual({ b: [1, 'x'] })
  })
})
