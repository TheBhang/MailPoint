import { describe, expect, it } from 'vitest'
import { Store } from './store'
import type { CryptKey, Message } from './types'

const key = (kind: CryptKey['kind'], address: string, own = false, expires: number | null = null): CryptKey => ({ id: 1, kind, address, name: '', issuer: '', mark: '', expires, own })
const make = (keys: CryptKey[]) => {
  const s = new Store()
  s.live = true; s.keys = keys; s.setOpt('crypt', true)
  const a = s.data.accounts[0]
  return { s, me: a.address.toLowerCase(), m: { id: 'x', accountId: a.id, to: 'Petr <Petr@b.example>', cc: '', bcc: '' } as Message }
}
describe('Šifrování při psaní', () => {
  it('bez doplňku se nic nemění, ale slíbené šifrování se nevynechá', () => {
    const { s, m } = make([]); s.setOpt('crypt', false)
    expect(s.cryptWay(m)).toBeUndefined(); expect(s.cryptWay({ ...m, encrypt: true })?.problem).toBeTruthy()
  })
  it('vybere způsob, na který mají klíč všichni', () => {
    const { s, m, me } = make([])
    s.keys = [key('pgp', me, true), key('smime', me, true), key('smime', 'petr@b.example')]
    expect(s.cryptWay({ ...m, encrypt: true })).toEqual({ kind: 'smime', sign: false, encrypt: true, problem: undefined })
    s.keys = [key('pgp', me, true), key('smime', me, true), key('pgp', 'petr@b.example')]
    expect(s.cryptWay({ ...m, encrypt: true, sign: true })).toMatchObject({ kind: 'pgp', sign: true, problem: undefined })
    expect(s.cryptWay({ ...m, encrypt: true, cc: 'eva@c.example' })?.problem).toContain('eva@c.example')
    expect(s.cryptWay({ ...m, encrypt: true, bcc: 'petr@b.example' })?.problem).toBeTruthy()
  })
  it('prošlý klíč nepoužije a podpis všech zpráv neblokuje účet bez klíče', () => {
    const { s, m, me } = make([]); s.setOpt('cryptSign', true)
    expect(s.cryptWay(m)).toBeUndefined()
    s.keys = [key('pgp', me, true), key('pgp', 'petr@b.example', false, 1)]
    expect(s.cryptWay({ ...m, encrypt: true })?.problem).toContain('petr@b.example')
    expect(s.cryptWay(m)).toMatchObject({ kind: 'pgp', sign: true, encrypt: false }); expect(s.cryptWay({ ...m, sign: false })).toBeUndefined()
  })
})
