import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import enEngine from '../../lang/en.engine.json'
import en from '../../lang/en.json'
import { strings } from '../../lang/strings.js'
import { translateEngine } from './lang'

const CZECH = /[ěščřžýáíéúůťďňó]/i, VISIBLE = /^@(title|label|aria-label|placeholder|name|note|alt)$/
/** Stejné v obou jazycích nebo věc, která se nepřekládá. */
const SAME = new Set(['Email', 'IMAP', 'SMTP', 'MailPoint', 'Seznam', '⌘/Ctrl + Enter', 'Enter', 'Escape', 'Čeština', 'English', 'Dobrý den,\n\n'])
/** Úpravy textu jsou pravidla češtiny, ne texty aplikace. */
const files = ['src', 'src/core'].flatMap(d => readdirSync(d).filter(f => /\.tsx?$/.test(f) && !/\.test\.|\.d\.ts$|^(text|lang)\.ts$/.test(f)).map(f => `${d}/${f}`))
const marks = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join()
describe('Angličtina', () => {
  it('má překlad každý text aplikace', () => {
    const miss = files.flatMap(f => (strings(readFileSync(f, 'utf8'), f) as { key: string; where: string }[]).filter(s => /\p{L}{2}/u.test(s.key) && !Object.hasOwn(en, s.key) && !SAME.has(s.key) && (CZECH.test(s.key) || s.where === 'jsx' || VISIBLE.test(s.where))).map(s => `${f}: ${s.key}`))
    expect(miss).toEqual([])
  })
  it('má překlad každé hlášení motoru', () => {
    const skip = /^(koš|odeslané|odeslaná pošta|rozepsané|nevyžádaná pošta|automatická zpráva|hromadná zpráva|zpráva není přímo pro mě|vlastní nebo neplatná adresa|a?á.*|\S{2,3}|Koš|Otevřít MailPoint|Nová zpráva|Ukončit|MailPoint běží na .*|MailPoint se nepodařilo spustit|Pozor: .*|Nastav heslo serveru .*|Heslo serveru musí .*)$/
    const miss = ['engine/src', 'server/src', 'src-tauri/src'].flatMap(d => readdirSync(d).filter(f => f.endsWith('.rs') && f !== 'spell.rs').flatMap(f => {
      const code = readFileSync(`${d}/${f}`, 'utf8').split('#[cfg(test)]')[0].replace(/^\s*\/\/.*$/gm, '')
      return [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map(m => m[1]).filter(s => CZECH.test(s)).map(s => { let n = 0; return s.replace(/\{[^}]*\}/g, () => `{${n++}}`) }).filter(s => !Object.hasOwn(enEngine, s) && !skip.test(s)).map(s => `${f}: ${s}`)
    }))
    expect(miss).toEqual([])
  })
  it('drží stejné vložené hodnoty a nezůstala v něm čeština', () => {
    for (const [a, b] of [...Object.entries(en), ...Object.entries(enEngine)]) { expect(marks(b), a).toBe(marks(a)); if (!/Kolář/.test(b)) expect(CZECH.test(b), b).toBe(false) }
  })
  it('přeloží složené hlášení a neznámé nechá', () => {
    expect(translateEngine('Zpráva odešla, ale kopii se nepodařilo uložit: Server imap.x.cz neodpověděl včas')).toBe('The message was sent, but its copy could not be saved: Server imap.x.cz did not respond in time')
    expect(translateEngine('NO [AUTH] failed')).toBe('NO [AUTH] failed')
  })
  it('obalí text, složený text i vložený výraz', async () => {
    const { translate } = await import('../../lang/strings.js'), out = (translate({ 'Ahoj {0}': 'Hi {0}', Zpět: 'Back', a: 'b' }) as any).transform("const x = `Ahoj ${y ? 'Zpět' : ''}`, o = { a: 1 }", '/p/src/x.ts').code
    expect(out).toContain(`__t("Ahoj {0}", (y ? __t("Zpět") : ''))`); expect(out).toContain('{ a: 1 }')
  })
})
