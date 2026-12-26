import { describe, expect, it } from 'vitest'
import { decodeText, mergePeople, parseContacts, toVcf } from './contacts'

const short = (t: string) => parseContacts(t).map(({ id: _, ...p }) => p)
describe('Kontakty', () => {
  it('načte vizitky nové i staré', () => {
    expect(short(['BEGIN:VCARD', 'VERSION:3.0', 'N:Nováková;Eva;;Ing.;', 'FN:Ing. Eva Nováková', 'item1.EMAIL;type=INTERNET;type=pref:Eva@Firma.example', 'EMAIL:eva@doma.example', 'TEL;TYPE=CELL:+420 777 123 456', 'ORG:Firma\\, s.r.o.;Obchod', 'NOTE:První\\nd', ' ruhý', 'END:VCARD',
      'BEGIN:VCARD', 'VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Dvo=C5=99=', '=C3=A1k;Petr', 'EMAIL;INTERNET:petr@x.example', 'END:VCARD', 'BEGIN:VCARD', 'END:VCARD'].join('\r\n'))).toEqual([
      { name: 'Ing. Eva Nováková', emails: ['eva@firma.example', 'eva@doma.example'], phone: '+420 777 123 456', company: 'Firma, s.r.o., Obchod', note: 'První\ndruhý' },
      { name: 'Petr Dvořák', emails: ['petr@x.example'], phone: '', company: '', note: '' }])
  })
  it('načte tabulky z Googlu, Outlooku i české', () => {
    expect(short('First Name,Middle Name,Last Name,Organization Name,Notes,E-mail 1 - Label,E-mail 1 - Value,E-mail 2 - Value,Phone 1 - Label,Phone 1 - Value\nJan,,Malý,"ACME, a.s.","řekl ""ano""\ndruhý řádek",* Work,jan@a.example ::: jm@a.example,j2@a.example,Mobile,777 1'))
      .toEqual([{ name: 'Jan Malý', emails: ['jan@a.example', 'jm@a.example', 'j2@a.example'], phone: '777 1', company: 'ACME, a.s.', note: 'řekl "ano"\ndruhý řádek' }])
    expect(short('"First Name","Last Name","Company","E-mail Address","E-mail Type","E-mail Display Name","Mobile Phone"\r\n"Iva","Bílá","","iva@o.example","SMTP","Iva Bílá (iva@o.example)","602"')).toEqual([{ name: 'Iva Bílá', emails: ['iva@o.example'], phone: '602', company: '', note: '' }])
    expect(short('\uFEFFJméno;Příjmení;E-mailová adresa;Telefon do zaměstnání\nOta;Černý;ota@c.example;123')).toEqual([{ name: 'Ota Černý', emails: ['ota@c.example'], phone: '123', company: '', note: '' }])
    expect(short('a,b\n1,2')).toEqual([])
    expect(decodeText(Uint8Array.from([0x8e, 0x6c, 0x75, 0x9d]).buffer)).toBe('Žluť')
  })
  it('opakované načtení nic nezdvojí ani nepřepíše', () => {
    const p = (x: object) => ({ id: 'i', name: 'Eva', emails: ['e@x.example'], phone: '1', company: '', note: 'moje', ...x })
    const r = mergePeople([p({})], [p({ id: 'n', name: 'Jiná', emails: ['e@x.example', 'f@x.example'], phone: '2', company: 'C', note: 'cizí' }), p({ id: 'z', name: 'Bez', emails: [] }), p({ id: 'q', name: 'BEZ', emails: [] })])
    expect(r).toEqual({ created: 1, updated: 1, people: [p({ emails: ['e@x.example', 'f@x.example'], phone: '1, 2', company: 'C' }), p({ id: 'z', name: 'Bez', emails: [] })] })
    expect(mergePeople(r.people, r.people)).toMatchObject({ created: 0, updated: 0 })
  })
  it('export jde načíst zpátky', () => {
    const l = [{ id: '1', name: 'Jan z Pole', emails: ['a@b.example'], phone: '1, 2', company: 'A; B, C', note: 'x\ny\\z' }]
    expect(short(toVcf(l))).toEqual(l.map(({ id: _, ...p }) => p))
  })
})
