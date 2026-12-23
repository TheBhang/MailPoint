import type { MailData, Message } from './types'
import { uid } from './types'

/** Všechny osoby, firmy a zprávy jsou smyšlené. */
export const ME = 'Jan Novák'
const accounts = [
  { id: 'osobni', name: 'OSOBNÍ', address: 'jan@osobni.example', color: '#e2604f' },
  { id: 'prace', name: 'PRÁCE', address: 'jan@studio.example', color: '#4c8df6' },
  { id: 'spolek', name: 'SPOLEK', address: 'vybor@spolek.example', color: '#3fae6a' },
]
const base = (account: number, fromName: string, fromAddress: string, subject: string, date: number, body: string, extra: Partial<Message> = {}): Message => ({
  id: uid(), accountId: accounts[account].id, folder: 'inbox', fromName, fromAddress,
  to: accounts[account].address, cc: '', subject, body, date,
  unread: false, flagged: false, pinned: false, labelIds: [], attachments: [], ...extra,
})

export function makeSample(now = Date.now()): MailData {
  const h = (hours: number) => now - hours * 3_600_000
  const at = (day: number, hour: number, minute = 0) => {
    const d = new Date(now); d.setDate(d.getDate() + day); d.setHours(hour, minute, 0, 0); return d.getTime()
  }
  const messages = [
    base(1, 'Klára Benešová', 'klara@studio.example', 'Podklady na pondělní schůzku', h(0.4), 'Ahoj Jane,\n\nposílám podklady na pondělní schůzku s klientem. Začínáme v 9:30 v malé zasedačce.\n\nProsím projdi hlavně stranu 4, kde je nový rozpočet 185 000 Kč. Potřebuji od tebe potvrzení do pátku.\n\nDíky,\nKlára', { unread: true, pinned: true, labelIds: ['dulezite'], attachments: [{ name: 'Podklady.pdf', size: '1,2 MB' }] }),
    base(0, 'Energie Sever', 'faktury@energiesever.example', 'Faktura č. 2026-1187', h(1.5), 'Dobrý den,\n\nv příloze najdete fakturu č. 2026-1187 na částku 2 340 Kč. Splatnost je za 14 dní.\n\nDěkujeme, že faktury platíte včas.\nEnergie Sever', { unread: true, labelIds: ['faktury'], attachments: [{ name: 'Faktura_2026-1187.pdf', size: '84 kB' }] }),
    base(0, 'Máma', 'mama@rodina.example', 'Štědrý večer', h(3), 'Ahoj Honzíku,\n\nv kolik přijedete? Večeře bude v 17:30. Vezmi prosím ten velký hrnec a něco k pití.\n\nTěšíme se na vás!\nMáma', { unread: true, flagged: true, labelIds: ['rodina'] }),
    base(2, 'Petr Hrubý', 'petr@spolek.example', 'Zimní výprava: potvrzení účasti', h(5), 'Ahoj všichni,\n\nchata je zamluvená pro 18 lidí. Potvrďte mi prosím účast do konce týdne. Záloha je 800 Kč na osobu.\n\nPetr'),
    base(1, 'Tomáš Vlk', 'tomas@klient.example', 'Připomínky k návrhu', h(7), 'Dobrý den,\n\nnávrh se nám líbí. Prosíme jen o dvě úpravy: větší logo v záhlaví a tmavší odstín modré.\n\nStihnete novou verzi do středy?\n\nS pozdravem\nTomáš Vlk', { flagged: true }),
    base(0, 'Knihy U Mostu', 'info@knihyumostu.example', 'Vaše objednávka je připravena', h(22), 'Dobrý den,\n\nobjednávka č. 55201 je připravena k vyzvednutí. Rezervaci držíme 7 dní.\n\nKnihy U Mostu'),
    base(0, 'Dráhy Pohoda', 'jizdenky@drahypohoda.example', 'Jízdenka Praha – Brno', h(27), 'Dobrý den,\n\nv příloze posíláme jízdenku. Odjezd v 8:15, vůz 4, místo 62.\n\nŠťastnou cestu!', { labelIds: ['cestovani'], attachments: [{ name: 'Jizdenka.pdf', size: '210 kB' }] }),
    base(1, 'Účetní Malá', 'mala@ucetni.example', 'Doklady za listopad', h(30), 'Dobrý den,\n\nchybí mi dva doklady za listopad: tankování a hosting. Pošlete je prosím co nejdříve.\n\nMalá', { labelIds: ['faktury'] }),
    base(2, 'Obecní úřad', 'podatelna@obec.example', 'Pronájem sálu schválen', h(52), 'Dobrý den,\n\nžádost o pronájem sálu byla schválena. Klíče si vyzvedněte v úředních hodinách.\n\nPodatelna'),
    base(0, 'Kino Hvězda', 'novinky@kinohvezda.example', 'Program na příští týden', h(75), 'Vybrali jsme pro vás pět nových filmů. Vstupenky lze rezervovat na pokladně.\n\nKino Hvězda'),
    base(1, 'Lucie Černá', 'lucie@studio.example', 'Fotky z focení', h(120), 'Ahoj,\n\nvybrala jsem 24 fotek z focení. Dej mi vědět, které použijeme na web.\n\nLucie', { attachments: [{ name: 'Vyber.zip', size: '48 MB' }] }),
    base(0, 'Výhra ihned', 'bonus@vyhra.example', 'Vyhráli jste telefon!!!', h(40), 'Klikněte a vyzvedněte si svou výhru.', { unread: true, folder: 'spam' }),
    base(1, ME, 'jan@studio.example', 'Návrh webu', h(26), 'Dobrý den,\n\nposílám první návrh webu.\n\nJan Novák', { folder: 'sent', to: 'tomas@klient.example', attachments: [{ name: 'Navrh.pdf', size: '3,4 MB' }] }),
  ]
  return {
    accounts: accounts.map(a => ({ ...a })), messages, arrivals: 0,
    labels: [
      { id: 'dulezite', name: 'Důležité', color: '#f2b632' }, { id: 'faktury', name: 'Faktury', color: '#4c8df6' },
      { id: 'cestovani', name: 'Cestování', color: '#9b6bf2' }, { id: 'rodina', name: 'Rodina', color: '#e5679a' },
    ],
    rules: [
      { id: uid(), name: 'Faktury se štítkem', enabled: true, field: 'subject', contains: 'faktura', labelId: 'faktury', markRead: false, flag: false },
      { id: uid(), name: 'Newslettery do archivu', enabled: false, field: 'sender', contains: 'novinky@', moveTo: 'archive', markRead: true, flag: false },
    ],
    events: [
      { id: uid(), title: 'Schůzka s klientem', start: at(5, 9, 30), end: at(5, 10, 30), notes: '', color: '#4c8df6', messageId: messages[0].id },
      { id: uid(), title: 'Večeře u rodičů', start: at(1, 17, 30), end: at(1, 21), notes: '', color: '#e5679a' },
      { id: uid(), title: 'Výbor spolku', start: at(-3, 18), end: at(-3, 19, 30), notes: '', color: '#3fae6a' },
    ],
    tasks: [
      { id: uid(), title: 'Potvrdit rozpočet Kláře', due: at(2, 12), done: false, messageId: messages[0].id },
      { id: uid(), title: 'Poslat účetní chybějící doklady', due: at(1, 10), done: false, messageId: messages[7].id },
      { id: uid(), title: 'Koupit vánoční papír', done: true },
    ],
  }
}

export function arrival(i: number): Message {
  const s = [
    [0, 'Internet Domů', 'platby@internetdomu.example', 'Faktura za připojení', 'Dobrý den,\n\nposíláme fakturu za připojení na částku 499 Kč.\n\nInternet Domů'],
    [1, 'Klára Benešová', 'klara@studio.example', 'Změna času schůzky', 'Ahoj,\n\nklient prosí o posun schůzky na 10:00. Hodí se ti to?\n\nKlára'],
    [2, 'Petr Hrubý', 'petr@spolek.example', 'Společná doprava', 'Ahoj,\n\nmám v autě tři volná místa. Kdo se přidá?\n\nPetr'],
  ][i % 3] as [number, string, string, string, string]
  return base(s[0], s[1], s[2], s[3], Date.now(), s[4], { unread: true })
}
