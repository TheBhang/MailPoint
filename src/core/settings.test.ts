import { describe, expect, it, vi } from 'vitest'
import type { Backend } from './backend'
import { htmlToText } from './html'
import { quietNow } from './options'
import { Store } from './store'

const orig = { id: '1', accountId: 'a', folder: 'inbox', fromName: 'Petr', fromAddress: 'p@x.example', to: 'me@x.example', cc: '', subject: 'S', body: 'text', date: 1, unread: true, flagged: false, attachments: [] }
async function start(state: any = null, accounts: any[] = [{ id: 'a', name: 'A', fullName: 'Eva', address: 'me@x.example', color: '#fff' }, { id: 'b', name: 'B', fullName: 'Eva', address: 'b@x.example', color: '#fff' }]) {
  const w = { state, rev: state ? 1 : 0, sent: [] as any[], fail: false, accounts }, s = new Store(), disk = new Map<string, any>()
  const backend = { kind: 'web', print: () => {}, saveAttachment: async () => ({ name: '' }), call: async (m: string, p: any = {}) => {
    if (m === 'mail.send') { if (w.fail) throw new Error('výpadek'); w.sent.push(p); return {} }
    if (m === 'state.put') { w.state = p.state; return { rev: ++w.rev } }
    if (m === 'accounts.update') { w.accounts = w.accounts.map(a => a.id === p.id ? { ...a, ...p } : a); return {} }
    return ({ 'accounts.list': w.accounts, 'mail.list': [orig, { ...orig, id: '2', date: 2 }, { ...orig, id: '3', date: 3 }], 'mail.sync': { newIds: [], errors: [] }, 'folders.list': [], 'contacts.list': [], 'mail.body': { text: 'celý', html: null }, 'state.get': { rev: w.rev, state: structuredClone(w.state) } } as any)[m]
  } } as unknown as Backend
  s.clean = h => h.replace(/<script.*?<\/script>/g, ''); s.hold = true
  s.vault = { put: async (id, f) => { if (f.length) disk.set(id, f); else disk.delete(id) }, all: async () => [...disk] }
  await s.connect(backend); await vi.waitFor(() => { if (s.ui.syncing) throw 0 })
  return { s, w, disk, backend }
}
const file = { name: 'a.txt', size: 1, data: 'QQ==' }
const draft = (s: Store) => { s.newDraft({ to: 'a@b.example', subject: 'S' }); return s.ui.composeId! }

describe('Odeslání se zdržením', () => {
  it('jde vzít zpět a jinak odejde právě jednou', async () => {
    const { s, w } = await start(), id = draft(s)
    s.send(id); expect(s.ui.composeId).toBeUndefined(); s.outbox(Date.now() + 4000); expect(w.sent).toHaveLength(0)
    s.ui.action!.run(); expect(s.ui.composeId).toBe(id); expect(s.message(id)!.sendAt).toBeUndefined()
    s.outbox(Date.now() + 60_000); expect(w.sent).toHaveLength(0)
    s.send(id); s.outbox(Date.now() + 6000); s.outbox(Date.now() + 6000)
    await vi.waitFor(() => expect(s.message(id)).toBeUndefined()); expect(w.sent).toHaveLength(1)
  })
  it('naplánovaná přežije restart i s přílohou, bez přílohy neodejde', async () => {
    const one = await start(), id = draft(one.s), at = Date.now() + 3_600_000
    one.s.setFiles(id, [file]); one.s.send(id, false, at); await one.s.syncState(true)
    const two = await start(one.w.state); two.disk.set(id, [file]); two.disk.set('smazaný', [file])
    await two.s.connect(two.backend); expect(two.disk.has('smazaný')).toBe(false); expect(two.s.message(id)!.sendAt).toBe(at)
    two.s.outbox(at - 1000); expect(two.w.sent).toHaveLength(0)
    two.s.outbox(at + 1000); await vi.waitFor(() => expect(two.w.sent[0]?.files).toEqual([file]))
    const three = await start(one.w.state), told = vi.fn(); three.s.remind = told; three.s.outbox(at + 1000); await new Promise(r => setTimeout(r, 20))
    expect(three.w.sent).toHaveLength(0); expect(told).toHaveBeenCalled(); expect(three.s.message(id)).toBeTruthy()
  })
  it('po spuštění počká na uložené přílohy', async () => {
    const one = await start(), id = draft(one.s), at = Date.now() + 1000
    one.s.setFiles(id, [file]); one.s.send(id, false, at); await one.s.syncState(true)
    const w = await start(one.w.state), s = new Store(); let tries = 0
    s.vault = { put: async () => {}, all: async () => { s.outbox(at + 5000); if (!tries++) throw new Error('zaneprázdněno'); return [[id, [file]]] } }
    await s.connect(w.backend); s.outbox(at + 5000)
    await vi.waitFor(() => expect(w.w.sent).toHaveLength(1)); expect(w.w.sent[0].files).toEqual([file])
  })
  it('účet bez hesla počká na přihlášení a pak zprávu odešle', async () => {
    const one = await start(), id = draft(one.s), at = Date.now() + 1000
    one.s.send(id, false, at); await one.s.syncState(true)
    const w = await start(one.w.state), s = new Store(), call = w.backend.call, asked: any[] = []
    w.backend.call = (async (m: string, p: any) => m === 'accounts.locked' ? ['a'] : m === 'accounts.password' ? (asked.push(p), null) : call(m, p)) as typeof call
    await s.connect(w.backend); expect(s.ui.locked).toEqual(['a'])
    s.outbox(at + 5000); expect(w.w.sent).toHaveLength(0)
    await s.unlock('a', 'heslo'); expect(asked).toEqual([{ id: 'a', password: 'heslo' }]); expect(s.ui.locked).toEqual([])
    s.outbox(at + 5000); await vi.waitFor(() => expect(w.w.sent).toHaveLength(1))
  })
  it('při chybě zůstane koncept a sama se neopakuje; otevřený koncept čeká', async () => {
    const { s, w } = await start(), id = draft(s); w.fail = true
    s.send(id, false, Date.now() + 1000); s.set({ composeId: id }); s.outbox(Date.now() + 2000); expect(s.message(id)!.sendAt).toBeTruthy()
    s.set({ composeId: undefined }); s.outbox(Date.now() + 2000); await vi.waitFor(() => expect(s.ui.toast).toContain('výpadek'))
    w.fail = false; s.outbox(Date.now() + 99_000); expect(w.sent).toHaveLength(0); expect(s.message(id)).toBeTruthy()
  })
})
describe('Podpisy a šablony', () => {
  it('starý podpis se převede, odpověď může mít jiný a změna odesílatele ho vymění', async () => {
    const { s, w } = await start(null, [{ id: 'a', name: 'A', fullName: 'Eva', address: 'me@x.example', color: '#fff', signature: 'Eva\n<firma>' }, { id: 'b', name: 'B', address: 'b@x.example', color: '#fff' }])
    expect(htmlToText(s.signatureFor('a', 'new')!.html)).toBe('Eva\n<firma>'); await vi.waitFor(() => expect(w.accounts[0].signature).toBe(''))
    s.change({ signatures: [...s.data.signatures!, { id: 'k', name: 'Krátký', html: '<div>E.</div>' }] }); s.setSignature('a', 'reply', 'k'); s.setSignature('b', 'new', 'k')
    const id = draft(s); expect(s.message(id)!.body).toContain('<firma>')
    s.setSender(id, 'b'); expect(s.message(id)!.html).toContain('E.'); expect(s.message(id)!.html).not.toContain('firma'); expect(s.message(id)!.fromAddress).toBe('b@x.example')
    s.newDraft({ replyTo: '1', to: 'p@x.example' }); expect(s.message(s.ui.composeId)!.body).toContain('E.')
    s.setSignature('a', 'reply', ''); s.newDraft({ replyTo: '1', to: 'p@x.example' }); expect(s.message(s.ui.composeId)!.html).not.toContain('mp-signature')
  })
  it('prázdný koncept jen s podpisem se nezaloží', async () => {
    const { s } = await start(); s.change({ signatures: [{ id: 'k', name: 'K', html: '<div>Eva</div><div>tel.</div>' }] }); s.setSignature('a', 'new', 'k')
    s.newDraft(); s.closeCompose(); expect(s.data.messages.filter(m => m.folder === 'drafts')).toHaveLength(0)
  })
  it('šablona doplní jméno a rozloučení jen bez podpisu', async () => {
    const { s } = await start(), t = { id: 't', title: 'T', text: 'Ahoj {jméno},\n\n{podpis}' }
    expect(s.fill(t, s.message('1')!)).toBe('Ahoj Petr,\n\nS pozdravem\nEva')
    s.change({ signatures: [{ id: 'k', name: 'K', html: '<div>Eva</div>' }] }); s.setSignature('a', 'new', 'k'); expect(s.fill(t, s.message('1')!)).toBe('Ahoj Petr,')
  })
})
describe('Volby', () => {
  it('ukládají se jen odchylky a nesmysl nahradí výchozí hodnota', async () => {
    const { s } = await start(); s.setOpt('after', 'list'); expect(s.data.options).toEqual([{ id: 'after', value: 'list' }]); s.setOpt('after', 'next'); expect(s.data.options).toEqual([])
    s.change({ options: [{ id: 'undoSeconds', value: 'x' }] }); expect(s.opt('undoSeconds')).toBe(5)
  })
  it('přečtení, další zpráva a koš se řídí nastavením', async () => {
    const { s } = await start(); s.setOpt('markRead', -1); s.select('2'); expect(s.message('2')!.unread).toBe(true)
    s.setOpt('after', 'prev'); s.move(['2'], 'archive'); expect(s.ui.selection).toEqual(['3'])
    s.setOpt('after', 'list'); s.setOpt('askTrash', true); s.trash(['3']); expect(s.message('3')!.folder).toBe('inbox'); s.ui.ask!.run(); expect([s.message('3')!.folder, s.ui.selection.length]).toEqual(['trash', 0])
  })
  it('tichý čas přes půlnoc', () => {
    const at = (h: number) => quietNow({ quiet: true, quietFrom: '22:00', quietTo: '07:00' }, new Date(2026, 0, 1, h))
    expect([at(21), at(23), at(3), at(7)]).toEqual([false, true, true, false])
  })
  it('záloha se obnoví, vyčistí a cizí soubor odmítne', async () => {
    const { s } = await start(); s.setOpt('zoom', 120); s.change({ signatures: [{ id: 'k', name: 'K', html: '<b>x</b><script>1</script>' }] })
    const text = s.exportSettings(), other = (await start()).s; expect(text).not.toContain('me@x.example')
    other.importSettings(text); expect([other.opt('zoom'), other.data.signatures![0].html]).toEqual([120, '<b>x</b>'])
    for (const bad of ['{', 'null', '{"a":1}']) expect(() => other.importSettings(bad)).toThrow('záloha')
  })
})
