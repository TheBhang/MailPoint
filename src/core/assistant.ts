import { LOCALE } from './lang'
import type { Message, Template } from './types'

/** Výtah zprávy podle jednoduchých pravidel, bez AI; rozhraní to uživateli říká. */
export function summarize(m: Message): string[] {
  const sentences = m.body.split('\n').filter(l => l.trim() && !l.startsWith('>'))
    .flatMap(l => l.replace(/([.!?])\s+(?=\p{Lu})/gu, '$1\n').split('\n')).map(s => s.trim()).filter(s => s.length > 12)
  const score = (s: string) =>
    (/\d/.test(s) ? 2 : 0) + (s.includes('?') ? 2 : 0) + (/pros|potřeb|potvr|termín|splatnost|please|need|confirm|deadline|due/i.test(s) ? 2 : 0)
  return sentences.map((s, i) => ({ s, i })).sort((a, b) => score(b.s) - score(a.s) || a.i - b.i)
    .slice(0, 3).sort((a, b) => a.i - b.i).map(x => x.s)
}
/** Výchozí šablony, dokud si je uživatel neupraví. */
export const TEMPLATES: Template[] = [
  { id: 't-potvrdit', title: 'Potvrdit', text: 'Dobrý den,\n\nděkuji za zprávu, potvrzuji.\n\n{podpis}' },
  { id: 't-pozdeji', title: 'Ozvu se později', text: 'Dobrý den,\n\nděkuji za zprávu. Podívám se na to a ozvu se.\n\n{podpis}' },
  { id: 't-odmitnout', title: 'Odmítnout', text: 'Dobrý den,\n\nděkuji za zprávu, tentokrát to bohužel nevyjde.\n\n{podpis}' },
]
/** {podpis} se vyplní jen tam, kde účet nemá vlastní podpis. */
export const fillTemplate = (text: string, x: { me: string; to: string; signed: boolean }) =>
  text.replace(/\{(podpis|signature)\}/gi, x.signed ? '' : `S pozdravem\n${x.me}`).replace(/\{(jméno|name)\}/gi, x.to).replace(/\{(datum|date)\}/gi, new Date().toLocaleDateString(LOCALE)).trimEnd()
