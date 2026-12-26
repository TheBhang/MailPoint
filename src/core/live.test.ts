import { describe, expect, it, vi } from 'vitest'
import type { Backend } from './backend'
import { merge } from './merge'
import { Store } from './store'

const mail = (id: string, p = {}) => ({ id, accountId: 'a', folder: 'inbox', fromName: 'X', fromAddress: 'x@x.example', to: 'me@x.example', cc: '', subject: id, body: 'text', date: 1, unread: true, flagged: false, attachments: [], ...p })
function fake() {
  const calls: [string, any][] = []
  const world = { list: [mail('1'), mail('2')] as any[], rev: 0, state: null as any, newIds: [] as string[], fail: '', folders: [{ accountId: 'a', key: 'x:Práce:1', title: 'Práce', more: true }] }
  const backend: Backend = {
    kind: 'web', print: () => {}, saveAttachment: async () => ({ name: '' }),
    call: async (m: string, p: any = {}) => {
      calls.push([m, p])
      if (m === world.fail) throw new Error('výpadek')
      const out: Record<string, () => any> = {
        'accounts.list': () => [{ id: 'a', name: 'A', fullName: 'Eva', address: 'me@x.example', color: '#fff' }], 'mail.list': () => structuredClone(world.list),
        'mail.sync': () => ({ newIds: world.newIds, errors: [] }), 'mail.body': () => ({ text: 'celý text', html: null }), 'mail.send': () => ({ warning: null }), 'folders.list': () => world.folders, 'mail.search': () => ['2'], 'contacts.list': () => [],
        'mail.purge': () => { world.list = world.list.filter(x => !p.ids.includes(x.id)) },
        'mail.update': () => { world.list = world.list.map(x => p.ids.includes(x.id) ? { ...x, ...p, ids: undefined } : x) },
        'state.get': () => ({ rev: world.rev, state: structuredClone(world.state) }),
        'state.put': () => p.rev === world.rev ? (world.state = p.state, { rev: ++world.rev }) : { rev: world.rev, state: structuredClone(world.state), conflict: true },
      }
      return out[m]?.()
    },
  }
  return { backend, calls, world, of: (m: string) => calls.filter(c => c[0] === m).map(c => c[1]) }
}
const idle = (s: Store) => vi.waitFor(() => { if (s.ui.syncing) throw 0 })

describe('Skutečná pošta', () => {
  it('posílá na server jen rozdíly', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.select('1'); s.move(['1'], 'archive', false); s.toggle(['2'], 'flagged'); s.toggle(['2'], 'pinned')
    expect(f.of('mail.update')).toEqual([{ ids: ['1'], unread: false }, { ids: ['1'], folder: 'archive' }, { ids: ['2'], flagged: true }])
  })
  it('sloučí štítky a úkoly ze dvou zařízení', async () => {
    const f = fake(), a = new Store(), b = new Store()
    await a.connect(f.backend); await idle(a); await a.syncState(true); await b.connect(f.backend); await idle(b)
    a.toggleLabel('faktury', ['1']); a.addTask('z Macu'); await a.syncState(true)
    b.toggle(['2'], 'pinned'); b.addTask('z webu'); await b.syncState(true); await a.syncState()
    for (const s of [a, b]) {
      expect(s.message('1')!.labelIds).toEqual(['faktury']); expect(s.message('2')!.pinned).toBe(true)
      expect(s.data.tasks.map(t => t.title).sort()).toEqual(['z Macu', 'z webu'])
    }
  })
  it('při chybě vrátí skutečný stav', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    f.world.fail = 'mail.update'; s.move(['1'], 'trash', false)
    await vi.waitFor(() => expect(s.message('1')!.folder).toBe('inbox'))
    expect(s.ui.toast).toContain('výpadek')
  })
  it('pravidla použije jen na nové zprávy', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.change({ rules: [{ id: 'r', name: '', enabled: true, field: 'sender', contains: 'x@', moveTo: 'archive', markRead: false, flag: false }] })
    f.world.list.push(mail('3')); f.world.newIds = ['3']; await s.sync()
    expect(f.of('mail.update')).toEqual([{ ids: ['3'], folder: 'archive' }])
  })
  it('odešle jednou a neúspěšný koncept zachová', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.newDraft({ to: 'a@b.example', subject: 'S' }); const id = s.ui.composeId!
    f.world.fail = 'mail.send'; s.send(id); await vi.waitFor(() => expect(s.ui.sending).toBe(false))
    expect(s.message(id)).toBeTruthy()
    f.world.fail = ''; s.send(id); s.send(id); await vi.waitFor(() => expect(s.ui.sending).toBe(false))
    expect(f.of('mail.send')).toHaveLength(2); expect(s.message(id)).toBeUndefined()
  })
  it('vlastní složky: zobrazení, přesun a pravidlo jen pro svůj účet', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.move(['1'], 'x:Práce:1', false); s.set({ view: 'folder:a:x:Práce:1' })
    expect(s.visible.map(m => m.id)).toEqual(['1']); expect(s.title()).toBe('Práce'); expect(s.olderSources).toHaveLength(1)
    const rule = (moveTo: string) => s.applyRules(s.message('2')!, [{ id: 'r', name: '', enabled: true, field: 'sender', contains: 'x@', moveTo, markRead: false, flag: false }]).folder
    expect([rule('a|x:Práce:1'), rule('b|x:Práce:1'), rule('a|x:Není')]).toEqual(['x:Práce:1', 'inbox', 'inbox'])
  })
  it('najde slova z těla, která seznam nemá', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.set({ search: 'schované od:x' }); expect(s.visible).toHaveLength(0)
    await vi.waitFor(() => expect(s.visible.map(m => m.id)).toEqual(['2'])); expect(f.of('mail.search')).toEqual([{ text: 'schovane' }])
  })
  it('trvale maže až po potvrzení a jen z koše', async () => {
    const s = new Store(), f = fake(); f.world.list[0].folder = 'trash'; await s.connect(f.backend); await idle(s)
    s.trash(['1', '2']); expect(f.of('mail.purge')).toEqual([]); expect(s.data.messages).toHaveLength(2)
    s.ui.ask!.run(); await vi.waitFor(() => expect(f.of('mail.purge')).toEqual([{ ids: ['1'] }])); expect(s.message('2')).toBeTruthy()
    f.world.fail = 'mail.purge'; f.world.list[0].folder = 'trash'; await s.reload(); s.trash(['2']); s.ui.ask!.run()
    await vi.waitFor(() => expect(s.message('2')).toBeTruthy()); expect(s.ui.toast).toContain('výpadek')
  })
  it('odpověď pošle HTML, citaci a podpis', async () => {
    const s = new Store(), f = fake(); s.clean = h => h; await s.connect(f.backend); await idle(s)
    s.change({ signatures: [{ id: 's', name: 'S', html: '<div>Eva &lt;3</div>' }] }); s.setSignature('a', 'new', 's')
    s.respond('reply', s.message('1')!, 'Díky'); await vi.waitFor(() => expect(s.ui.composeId).toBeTruthy())
    s.send(s.ui.composeId!); await vi.waitFor(() => expect(f.of('mail.send')).toHaveLength(1))
    const m = f.of('mail.send')[0]
    expect(m.to).toBe('x@x.example'); expect(m.replyTo).toBe('1'); expect(m.body).toMatch(/^Díky\n\nEva <3\n\n[^]*> celý text$/)
    expect(m.html).toContain('Eva &lt;3'); expect(m.html).toContain('<blockquote'); expect(m.html).toContain('celý text')
  })
  it('upozorní na chybějící předmět a přílohu', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.newDraft({ to: 'a@b.example', subject: 'S', body: 'posílám přílohu' }); s.send(s.ui.composeId!)
    expect(s.ui.ask?.text).toContain('příloze'); expect(f.of('mail.send')).toHaveLength(0)
    s.ui.ask!.run(); await vi.waitFor(() => expect(f.of('mail.send')).toHaveLength(1))
  })
  it('zahozený koncept jde vrátit', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.newDraft({ subject: 'S' }); const id = s.ui.composeId!; s.discard(id); expect(s.message(id)).toBeUndefined()
    s.undo(); expect(s.message(id)!.subject).toBe('S')
  })
  it('ukázku skutečná pošta nepřepíše', async () => {
    const mem = new Map<string, string>(), s = new Store({ getItem: k => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v) } })
    await s.connect(fake().backend); s.addTask('soukromé')
    expect([...mem.values()].join()).not.toContain('soukromé')
  })
  it('sloučení respektuje smazání', () => {
    const x = { id: 'x' }, y = { id: 'y' }
    expect(merge({ t: [x, y] }, { t: [y] }, { t: [x, y] })).toEqual({ t: [y] })
    expect(merge({ t: [x, y] }, { t: [x, y] }, { t: [x] })).toEqual({ t: [x] })
  })
})

describe('První spuštění', () => {
  it('bez účtu nabídne přidání a po přidání zmizí ukázka', async () => {
    const f = fake(), s = new Store(); let accounts: any[] = []
    const call = f.backend.call
    f.backend.call = (async (m: string, p: any) => { if (m === 'accounts.list') return accounts; return call(m, p) }) as typeof call
    await s.connect(f.backend)
    expect(s.ui.welcome).toBe('add')
    s.openTour(); expect(s.ui.welcome).toBeUndefined()
    accounts = [{ id: 'a', name: 'A', address: 'me@x.example', color: '#fff' }]
    await s.connect(f.backend); await idle(s)
    expect([s.live, s.ui.welcome, s.data.messages.length, s.data.accounts.length]).toEqual([true, undefined, 2, 1])
    accounts = []; await s.connect(f.backend)
    expect([s.live, s.ui.welcome]).toEqual([false, 'add'])
  })
  it('hlídá odpověď a připomene se jen jednou', async () => {
    const s = new Store(), f = fake(), call = f.backend.call, said: string[] = [], day = 86_400_000
    f.backend.call = (async (m: string, p?: object) => m === 'mail.send' ? (await call(m, p), { thread: 'T' }) : call(m, p)) as Backend['call']
    await s.connect(f.backend); await idle(s); s.remind = (a, b) => said.push(`${a}: ${b}`)
    const write = async (subject: string) => { s.newDraft({ to: 'Bob <B@b.example>', subject, watchDays: 3 }); s.send(s.ui.composeId!); await vi.waitFor(() => expect(s.data.watches!.some(w => w.subject === subject)).toBe(true)); await idle(s) }
    await write('Nabídka'); await write('Dotaz')
    s.change({ watches: s.data.watches!.map(w => w.subject === 'Dotaz' ? { ...w, thread: 'přepsaný' } : w) })
    f.world.list.push(mail('s', { folder: 'sent', subject: 'Nabídka', to: 'b@b.example', thread: 'T', date: Date.now() }), mail('jiná', { thread: 'Q', fromAddress: 'b@b.example', date: Date.now() }), mail('vlastní', { thread: 'T', fromAddress: 'ME@x.example', date: Date.now() }))
    await s.sync(true)
    s.checkWatches(); expect(s.data.watches).toHaveLength(2)
    expect([s.count('waiting'), s.watchOf(s.message('s')!)?.subject]).toEqual([1, 'Nabídka'])
    s.checkWatches(Date.now() + 4 * day); s.checkWatches(Date.now() + 5 * day)
    expect(said).toEqual(['Zatím bez odpovědi: Nabídka · b@b.example', 'Zatím bez odpovědi: Dotaz · b@b.example'])
    // Odpověď se pozná podle konverzace, a když ji server přepsal, podle předmětu a odesílatele.
    f.world.list.push(mail('r', { thread: 'T', subject: 'úplně jiný', date: Date.now() }), mail('d', { thread: 'W', subject: 'RE: Re: Dotaz', fromAddress: 'b@b.example', date: Date.now() }))
    await s.sync(true); s.checkWatches(); expect(s.data.watches).toEqual([])
  })
  it('kontakty mají v našeptávání přednost a nezdvojí se', async () => {
    const s = new Store(), f = fake(); await s.connect(f.backend); await idle(s)
    s.contacts = [{ address: 'e@x.example', name: 'z pošty' }, { address: 'o@x.example', name: 'O' }]
    s.savePerson({ id: 'p', name: 'Eva', emails: ['e@x.example', 'e2@x.example'] })
    expect(s.book.map(c => `${c.name} ${c.address}`)).toEqual(['Eva e@x.example', 'Eva e2@x.example', 'O o@x.example'])
    await s.syncState(true); const t = new Store(); await t.connect(f.backend); expect(t.person('E2@x.example')?.name).toBe('Eva')
    const z = new Store(); z.importSettings(s.exportSettings()); expect(z.data.people).toHaveLength(1)
  })
})
