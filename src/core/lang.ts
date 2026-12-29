/** Jazyk aplikace. Čeština je v kódu, ostatní jazyky ve složce lang; texty obalí překladem doplněk pro Vite v lang/strings.js. */
import en from '../../lang/en.json'
import enEngine from '../../lang/en.engine.json'

export type Lang = 'cs' | 'en'
export const LANGS: [Lang, string][] = [['cs', 'Čeština'], ['en', 'English']]
const KEY = 'mailpoint.lang', saved = typeof localStorage === 'undefined' ? null : localStorage.getItem?.(KEY)
export const LANG: Lang = saved === 'en' ? 'en' : 'cs'
export const LOCALE = LANG === 'en' ? 'en-GB' : 'cs-CZ'
/** Texty se skládají při načtení, změna proto aplikaci načte znovu. */
export function setLang(l: Lang) { localStorage.setItem(KEY, l); location.reload() }

export const fill = (text: string, args: unknown[]) => args.length ? text.replace(/\{(\d)\}/g, (_, i) => String(args[+i])) : text
export const t = (key: string, ...args: unknown[]) => fill(LANG === 'cs' ? key : (en as Record<string, string>)[key] ?? key, args)

const safe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Věty motoru od nejdelší, aby kratší nepřeložila jen kus delší. */
const RULES = Object.entries(enEngine).sort((a, b) => b[0].length - a[0].length).map(([cs, to]) => ({ find: new RegExp(cs.split(/\{\d\}/).map(safe).join('(.+?)') + (/\{\d\}$/.test(cs) ? '$' : ''), 's'), to }))
/** Přeloží hlášení motoru. Vložené části, třeba odpověď serveru, nechá nebo přeloží samostatně. */
export function translateEngine(text: string): string {
  for (const { find, to } of RULES) {
    const m = find.exec(text)
    if (m) return text.slice(0, m.index) + fill(to, m.slice(1).map(translateEngine)) + translateEngine(text.slice(m.index + m[0].length))
  }
  return text
}
const TALK = new Set(['error', 'errors', 'warning', 'note'])
export const engine = (text: string) => LANG === 'cs' ? text : translateEngine(text)
/** V odpovědi motoru přeloží jen hlášení, obsah pošty nikdy. */
export function reply<T>(v: T): T {
  if (LANG === 'cs' || !v || typeof v !== 'object' || Array.isArray(v)) return v
  const say = (x: unknown): unknown => typeof x === 'string' ? engine(x) : Array.isArray(x) ? x.map(say) : x && typeof x === 'object' ? { ...x, ...('error' in x && { error: say(x.error) }) } : x
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, TALK.has(k) ? say(x) : x])) as T
}
