import { describe, expect, it } from 'vitest'
import type { Backend } from './backend'
import { Store } from './store'

// Spouští se přes scripts/test-sync.sh: dva samostatné motory nad jednou zkušební schránkou.
declare const process: { env: Record<string, string | undefined> }
const { MP_A: A, MP_B: B, MP_TEST_IMAP: IMAP, MP_TEST_SMTP: SMTP } = process.env

describe.skipIf(!A || !B)('Dva počítače nad jednou schránkou', () => {
  const head = { 'content-type': 'application/json', 'x-mailpoint': '1' }
  const device = async (url: string) => {
    const cookie = (await fetch(`${url}/api/login`, { method: 'POST', headers: head, body: '{"password":"zkusebni-heslo-123"}' })).headers.get('set-cookie')!.split(';')[0]
    const call = async (method: string, params: object = {}) => { const v = await (await fetch(`${url}/api/call`, { method: 'POST', headers: { ...head, cookie }, body: JSON.stringify({ method, params }) })).json(); if (v.error) throw new Error(v.error); return v.result }
    await call('accounts.add', { password: 'demopass', account: { name: 'P', fullName: 'Demo', address: 'demo@a.example', color: '#fff', username: 'demouser', imapHost: '127.0.0.1', imapPort: +IMAP!, smtpHost: '127.0.0.1', smtpPort: +SMTP!, insecureLocal: true } })
    const s = new Store(); await s.connect({ kind: 'web', print: () => {}, saveAttachment: async () => ({ name: '' }), call } as unknown as Backend)
    for (let i = 0; i < 100 && (s.ui.syncing || !s.data.messages.some(m => m.folder !== 'drafts')); i++) await new Promise(r => setTimeout(r, 100))
    return { s, call, id: s.data.accounts[0].id }
  }
  const letters = (s: Store) => s.data.messages.filter(m => m.folder === 'inbox').sort((x, y) => x.date - y.date || (x.mid! < y.mid! ? -1 : 1))

  it('zapnutí, změny z obou stran, souběh, špatné heslo a smazaná složka', async () => {
    const a = await device(A!), b = await device(B!), pass = 'společné heslo 1'
    expect(a.id).not.toBe(b.id); expect(await a.s.lookShare(a.id)).toBe(false)
    a.s.addTask('Z počítače A'); const first = letters(a.s)[0]; a.s.change({ messages: a.s.data.messages.map(m => m.id === first.id ? { ...m, pinned: true } : m) })
    expect(await a.s.startShare(a.id, pass)).toBe(false); expect(await b.s.lookShare(b.id)).toBe(true)
    await expect(b.s.startShare(b.id, 'úplně jiné heslo')).rejects.toThrow('nesedí'); expect(b.s.ui.share).toBeUndefined(); expect(await b.call('share.load')).toBeNull()
    expect(await b.s.startShare(b.id, pass)).toBe(true)
    expect(b.s.data.tasks.map(t => t.title)).toEqual(['Z počítače A']); expect(letters(b.s).find(m => m.pinned)?.mid).toBe(first.mid)
    // Oba změní něco jiného a pošlou to zároveň.
    a.s.addTask('A2'); b.s.addTask('B2'); await Promise.all([a.s.syncShare(), b.s.syncShare()]); for (const d of [a, b, a]) await d.s.syncShare()
    for (const d of [a, b]) { expect(d.s.data.tasks.map(t => t.title).sort()).toEqual(['A2', 'B2', 'Z počítače A']); expect(d.s.ui.share?.error).toBeUndefined() }
    const heads = async () => (await a.call('share.pull', { known: [] })).heads as string[], one = await heads(); expect(one).toHaveLength(1)
    // Bez změn se nic neposílá.
    await a.s.syncShare(); await b.s.syncShare(); expect(await heads()).toEqual(one)
    // Složka se synchronizací se neukazuje ani jako složka, ani jako zprávy.
    await a.call('mail.sync', { full: true }); expect((await a.call('folders.list')).some((f: { title: string }) => /sync/i.test(f.title))).toBe(false); expect((await a.call('mail.list')).some((m: { mid: string }) => m.mid.endsWith('mailpoint.sync'))).toBe(false)
    // Restart aplikace naváže na uložený stav.
    const again = new Store(); await again.connect({ kind: 'web', print: () => {}, call: b.call } as unknown as Backend); expect(again.ui.share?.account).toBe(b.id)
    again.change({ tasks: again.data.tasks.filter(t => t.title !== 'A2') }); await again.syncShare(); await again.syncShare(); await a.s.syncShare(); expect(a.s.data.tasks.map(t => t.title).sort()).toEqual(['B2', 'Z počítače A'])
    // Data ve schránce někdo smazal: počítače je obnoví, samy o nic nepřijdou.
    await a.s.stopShare(true); await again.syncShare(); expect(again.data.tasks).toHaveLength(2); expect(await b.s.lookShare(b.id)).toBe(true)
    // Nový začátek s jiným heslem.
    await a.s.startShare(a.id, 'nové heslo 1234', true); await again.syncShare(); expect(again.ui.share?.error).toContain('jiné heslo'); expect(again.data.tasks).toHaveLength(2)
  }, 90_000)
})
