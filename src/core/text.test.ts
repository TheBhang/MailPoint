import { describe, expect, it, vi } from 'vitest'
import { diffWords, fix, longer, patchTexts, rephrase, shorter, TASKS } from './text'
import { pickModel, prompt, tidy, writePrompt } from './model'
import type { Backend } from './backend'
import { Store } from './store'

describe('Úpravy textu', () => {
  it('oprava zůstane ve svých kouscích textu', () => {
    expect(patchTexts(['Dobrý ', 'ten', ', posílam vám ', 'smlouvu'], 'Dobrý den, posílám vám smlouvu')).toEqual(['Dobrý ', 'den', ', posílám vám ', 'smlouvu'])
    expect(patchTexts(['konec', 'Zacatek'], 'konec Začátek', [true, true])).toEqual(['konec', 'Začátek'])
    expect(patchTexts(['to to je ono'], 'to je ono')).toEqual(['to je ono'])
    expect(patchTexts(['aby jsme prišli', ' včas'], 'abychom přišli včas')).toEqual(['abychom přišli', ' včas'])
    expect(patchTexts(['jdu domu'], 'A jdu hned domů.')).toEqual(['A jdu hned domů.'])
    expect(patchTexts(['a  b\n', '', 'c'], 'a  b\nc')).toEqual(['a  b\n', '', 'c'])
    expect(patchTexts(['stejný text'], 'stejný text')).toEqual(['stejný text'])
  })
  it('rozdíl po slovech složí zpět oba texty', () => {
    const a = 'x a b c d'.split(' '), b = 'a c e d f'.split(' '), d = diffWords(a, b)
    expect(d.filter(x => x.kind !== 'add').map(x => x.word)).toEqual(a); expect(d.filter(x => x.kind !== 'del').map(x => x.word)).toEqual(b)
  })
  const check = async (list: string[]) => Object.fromEntries(Object.entries({ 'posílam': ['posílám'], 'Prosim': ['Prosím'], 'schuzku': ['schůzku'], 'ktery': ['který'], 'Novak': ['Novák'], 'xyzq': ['xyz', 'xyl'] }).filter(([w]) => list.includes(w)).map(([w, l]) => [w, { list: l, sure: l.length === 1 }]))
  it('oprava spojí slovník, čárky i mezery', async () => {
    const r = await fix('dobrý den ,\n\nposílam soubor ktery jste chtěli,a myslím že je hotový. prosím aby jste mi napsali v 10.30 na a.b@c.cz . Volal pan Novak xyzq', check)
    expect(r.text).toBe('Dobrý den,\n\nposílám soubor, který jste chtěli, a myslím, že je hotový. Prosím, abyste mi napsali v 10.30 na a.b@c.cz. Volal pan Novak xyzq')
    expect(r.open).toEqual({ Novak: ['Novák'], xyzq: ['xyz', 'xyl'] })
    expect((await fix('xyzq', check, w => w === 'xyzq')).open).toEqual({}); expect((await fix('to je', check, undefined, false)).text).toBe('to je')
  })
  it('volitelný model', () => {
    expect(tidy('<think>hm</think>\n<text>\nAhoj **světe**\n</text>')).toBe('Ahoj světe'); expect(tidy('„Ahoj.“', 'ahoj')).toBe('Ahoj.')
    expect(prompt('longer', 'abc')).toMatchObject({ system: expect.stringContaining('Rozepiš'), text: '<text>\nabc\n</text>' })
    expect(writePrompt('poděkuj', { subject: 'S', quoteText: 'Od X:\n\n> text' } as any, 'Eva', true).text).toContain('Od X:\n\ntext')
    const s = (n: string[]) => ({ running: true, pull: null, models: n.map(name => ({ name, size: 1 })) })
    expect([pickModel(s(['x', 'gemma3:4b']), ''), pickModel(s(['x', 'gemma3:4b']), 'x'), pickModel(s([]), '')]).toEqual(['gemma3:4b', 'x', undefined])
  })
  it('správný text nechá být', async () => {
    for (const t of ['Přijdu, i když prší, protože musím.', 'Schůzka 23. prosince v 8.30 (např. u nás) platí.', 'To je věc, o které jsme mluvili, a bez níž to nejde.', 'Web www.a.cz a cena 1.500,50 Kč :-)', 'Dům, ve kterém bydlím, se prodal.', 'Udělám to, jen když budu moct.', 'Díky! Ozvu se...', 'Tak, že to půjde.', 'a) první, b) druhý'.replace('a)', 'A)')]) expect((await fix(t, check)).text).toBe(t)
  })
  it('úpravy textu', () => {
    expect(longer('Dobrý den, posílám smlouvu. Můžete ji podepsat?')).toBe('Dobrý den,\n\ndoufám, že se máte dobře. Posílám smlouvu. Můžete ji podepsat?\n\nDejte mi prosím vědět, jakmile to bude možné. Předem děkuji za odpověď. Pokud by bylo cokoli nejasné, neváhejte se mi ozvat.')
    expect(longer('Ahoj Petře,\n\npřijdu pozdě, mám práci atd.\n\nMěj se')).toContain('Ahoj Petře,\n\ndoufám, že se máš dobře. Přijdu pozdě, mám práci a tak dále.'); expect(longer('Ahoj Petře,\n\nx\n\nMěj se').endsWith('Měj se')).toBe(true)
    expect(shorter('Dobrý den, doufám, že se máte dobře. V podstatě bych vás chtěl velmi poprosit, v případě, že máte čas, o kontrolu.')).toBe('Dobrý den. V podstatě bych vás chtěl poprosit, pokud máte čas, o kontrolu.')
    expect(rephrase('Také pošlu fakturu, protože je potřeba ji zaplatit. Proto, že to spěchá.')).toBe('Rovněž zašlu fakturu, jelikož je třeba ji zaplatit. Proto, že to spěchá.')
    const run = (id: string, t: string) => TASKS.find(x => x.id === id)!.run!(t)
    expect(run('formal', 'Ahoj, díky moc za info. Jo, mrknu na to.')).toBe('Dobrý den, velice děkuji za informace. Ano, podívám se na to.')
    expect(run('friendly', 'Dobrý den, děkuji. S pozdravem')).toBe('Ahoj, díky. Měj se hezky')
  })
})

/** Dvě okna nad jedním motorem. */
function world() {
  const w = { state: null as any, rev: 0, sent: [] as any[], failPut: false, opened: [] as string[], closed: 0, disk: new Map<string, any>() }
  const make = () => {
    const s = new Store()
    s.clean = h => h; s.hold = true; s.vault = { put: async (id, f) => { if (f.length) w.disk.set(id, f); else w.disk.delete(id) }, all: async () => [...w.disk] }
    const backend = { kind: 'app', print() {}, saveAttachment: async () => ({ name: '' }), openDraft: async (id: string) => { w.opened.push(id) }, closeDraft: () => { w.closed++ }, call: async (m: string, p: any) => {
      if (m === 'mail.send') { w.sent.push(p); return {} }
      if (m === 'state.put') { if (w.failPut) throw new Error('disk'); if (p.rev !== w.rev) return { conflict: true, rev: w.rev, state: structuredClone(w.state) }; w.state = structuredClone(p.state); return { rev: ++w.rev } }
      return ({ 'accounts.list': [{ id: 'a', name: 'A', fullName: 'Eva', address: 'me@x.example', color: '#fff' }], 'mail.list': [], 'mail.sync': { newIds: [], errors: [] }, 'folders.list': [], 'contacts.list': [], 'state.get': { rev: w.rev, state: structuredClone(w.state) } } as any)[m]
    } } as unknown as Backend
    return { s, backend }
  }
  return { w, make }
}
async function pair() {
  const { w, make } = world(), main = make(), win = make()
  await main.s.connect(main.backend); await vi.waitFor(() => { if (main.s.ui.syncing) throw 0 })
  main.s.newDraft({ to: 'p@b.example', subject: 'S' }); await vi.waitFor(() => expect(w.opened).toHaveLength(1))
  const id = w.opened[0]; await win.s.connectDraft(win.backend, id)
  return { w, main: main.s, win: win.s, id }
}
describe('Psaní v samostatném okně', () => {
  it('text, příloha i odeslání projdou přes hlavní okno právě jednou', async () => {
    const { w, main, win, id } = await pair()
    expect(main.ui.composeId).toBeUndefined(); expect(win.ui.composeId).toBe(id)
    win.update([id], () => ({ html: '<div>nový</div>', body: 'nový' })); win.setFiles(id, [{ name: 'a.txt', size: 1, data: 'QQ==' }])
    main.setOpt('zoom', 120); await main.syncState(true)
    win.send(id); await vi.waitFor(() => expect(w.closed).toBe(1))
    await main.syncState(); main.outbox(Date.now() + 60_000); win.outbox(Date.now() + 60_000); expect(w.sent).toHaveLength(0)
    await main.draftClosed(id); expect(main.ui.toast).toBe('Odesílám…'); expect(main.opt('zoom')).toBe(120); expect(main.idle).toBe(false)
    main.outbox(Date.now() + 60_000); await vi.waitFor(() => expect(w.sent).toHaveLength(1))
    expect(w.sent[0].body).toBe('nový'); expect(w.sent[0].files).toHaveLength(1); await vi.waitFor(() => expect(main.idle).toBe(true))
  })
  it('vrácení otevře okno znovu', async () => {
    const { w, main, win, id } = await pair()
    win.send(id); await vi.waitFor(() => expect(w.closed).toBe(1)); await main.draftClosed(id)
    main.ui.action!.run(); await vi.waitFor(() => expect(w.opened).toEqual([id, id])); expect(w.state.drafts[0].sendAt).toBeUndefined()
  })
  it('při chybě uložení okno zůstane a nic neodejde', async () => {
    const { w, win, id } = await pair()
    w.failPut = true; win.send(id); await vi.waitFor(() => expect(win.ui.toast).toContain('nepodařilo')); expect(w.closed).toBe(0); expect(win.message(id)!.sendAt).toBeUndefined()
  })
  it('zavření prázdného konceptu ho zahodí, zahození se ptá', async () => {
    const { w, win, id } = await pair()
    win.discard(id); expect(win.message(id)).toBeTruthy(); win.ui.ask!.run(); await vi.waitFor(() => expect(w.closed).toBe(1)); expect(w.state.drafts).toHaveLength(0)
  })
})
