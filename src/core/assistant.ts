import type { Message } from './types'

/**
 * Pomocník zatím není napojený na AI. Běží místně podle jednoduchých pravidel
 * a rozhraní to uživateli říká. Skutečný model se napojí výměnou těchto funkcí.
 */
export function summarize(m: Message): string[] {
  const sentences = m.body.split('\n').filter(l => l.trim() && !l.startsWith('>'))
    .flatMap(l => l.replace(/([.!?])\s+(?=\p{Lu})/gu, '$1\n').split('\n')).map(s => s.trim()).filter(s => s.length > 12)
  const score = (s: string) =>
    (/\d/.test(s) ? 2 : 0) + (s.includes('?') ? 2 : 0) + (/pros|potřeb|potvr|termín|splatnost/i.test(s) ? 2 : 0)
  return sentences.map((s, i) => ({ s, i })).sort((a, b) => score(b.s) - score(a.s) || a.i - b.i)
    .slice(0, 3).sort((a, b) => a.i - b.i).map(x => x.s)
}
/** S vlastním podpisem účtu se rozloučení nepřidává. */
export const REPLIES = (name: string, signed = false) => [
  { title: 'Potvrdit', text: `Dobrý den,\n\nděkuji za zprávu, potvrzuji.${signed ? "" : `\n\nS pozdravem\n${name}`}` },
  { title: 'Ozvu se později', text: `Dobrý den,\n\nděkuji za zprávu. Podívám se na to a ozvu se.${signed ? "" : `\n\nS pozdravem\n${name}`}` },
  { title: 'Odmítnout', text: `Dobrý den,\n\nděkuji za zprávu, tentokrát to bohužel nevyjde.${signed ? "" : `\n\nS pozdravem\n${name}`}` },
]
