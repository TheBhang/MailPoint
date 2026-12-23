/** Opravy a úpravy textu podle pravidel. Všechno běží v aplikaci, bez jazykového modelu. */
export type Checked = Record<string, { list: string[]; sure: boolean }>
type Pair = [string, string]
const upper = (s: string) => s.replace(/\p{L}/u, c => c.toUpperCase())
const L = '\\p{L}'
/** Vymění celá slova nebo slovní spojení a zachová velké písmeno na začátku. */
export function swap(text: string, pairs: Pair[]) {
  for (const [from, to] of pairs) text = text.replace(new RegExp(`(^|[^${L}\\d])(${from})(?![${L}\\d])`, 'giu'), (_, pre: string, old: string) =>
    pre + (old[0] !== old[0].toLowerCase() ? upper(to) : to))
  return text
}

// Opravy

const COMMON: Pair[] = [
  ['aby jsme', 'abychom'], ['aby jste', 'abyste'], ['aby jsi', 'abys'], ['aby jsem', 'abych'], ['kdyby jsme', 'kdybychom'], ['kdyby jste', 'kdybyste'], ['kdyby jsi', 'kdybys'], ['kdyby jsem', 'kdybych'],
  ['by jsme', 'bychom'], ['by jste', 'byste'], ['by jsi', 'bys'], ['by jsem', 'bych'], ['bysme', 'bychom'], ['abysme', 'abychom'], ['kdybysme', 'kdybychom'],
  ['vyjímka', 'výjimka'], ['vyjímku', 'výjimku'], ['vyjímky', 'výjimky'], ['vyjímečně', 'výjimečně'], ['vyjímečný', 'výjimečný'], ['standartní', 'standardní'], ['standartně', 'standardně'], ['zkrz', 'skrz'], ['příde', 'přijde'], ['přídu', 'přijdu'], ['přídeš', 'přijdeš'], ['přídete', 'přijdete'], ['přídem', 'přijdeme'], ['pude', 'půjde'], ['pudu', 'půjdu'], ['pudeme', 'půjdeme'], ['dyž', 'když'], ['na schledanou', 'na shledanou'], ['nashledanou', 'na shledanou'], ['naschledanou', 'na shledanou'],
  // „patku“ slovník zná (patka), ale takhle jde skoro vždy o den.
  ['do patku', 'do pátku'], ['v patek', 'v pátek'], ['na patek', 'na pátek'], ['příští patek', 'příští pátek'],
  ['dopředu děkuji', 'předem děkuji'], ['minulí týden', 'minulý týden'], ['minulí měsíc', 'minulý měsíc'], ['minulí rok', 'minulý rok'],
]
const SHORT = /(?:^|[\s(])(?:např|tzn|tj|atd|apod|č|čís|str|p|pí|ing|mgr|bc|dr|mudr|judr|phdr|rndr|doc|prof|cca|resp|popř|příp|mj|tel|ul|hod|min|tis|mil|ref|sv|st|ml|obr|tab|kap|odst|písm|sb|vs|\p{L})$/iu
/** Mezery, interpunkce, časté chyby a velká písmena na začátku vět. */
export function tidyText(text: string, whole = true) {
  text = swap(text, COMMON)
    .replace(/[ \u00a0]+([,;:!?]|\.(?!\.|\d|\p{L}))(?=\s|$|["“)])/gu, (all, c, i: number, t: string) => /[:;]/.test(c) && /[()DPp]/.test(t[i + all.length] ?? '') ? all : c)
    .replace(/(\p{L})([,;])(?=\p{L})/gu, '$1$2 ').replace(/(\p{L})[ \u00a0]*\.\.[ \u00a0]*(?=\p{L})/gu, '$1. ').replace(/(\S)[ \u00a0]{2,}(?=\S)/g, '$1 ')
    .replace(/,{2,}/g, ',').replace(/([!?])\1{2,}/g, '$1').replace(/\.{4,}/g, '…')
    .replace(new RegExp(`(^|[^${L}])(že|na|v|ve|se|je|do|pro|jsem|s|z|k|o|a|i|by) \\2(?!${L})`, 'giu'), '$1$2')
  // Tečka ve zkratce, čísle, adrese webu ani e-mailu větu nekončí.
  text = text.replace(/([.!?])( +|\n+)(\p{Ll})/gu, (all, end, gap, c, i: number, t: string) => {
    const before = t.slice(Math.max(0, i - 12), i)
    return end === '.' && (SHORT.test(before) || /[\d.]$/.test(before)) ? all : end + gap + c.toUpperCase()
  })
  return whole ? text.replace(/^(\s*)(\p{Ll})(?!\S*[@/.]\S)/u, (_, s, c) => s + c.toUpperCase()) : text
}
const FREE = 'a|i|ani|nebo|či|jen|jenom|než|tak|proto|jako|zatímco|právě|hlavně|zejména|ne|například|teprve|pouze|leda|místo|takže|to|ale|včetně|přesně|zvlášť|alespoň|aspoň|zrovna|především|co|kromě toho'
const PREP = 'v|ve|s|se|z|ze|k|ke|o|u|na|do|od|po|za|pro|při|před|pod|nad|mezi|bez|podle|přes|kolem|kvůli|díky|proti|během|skrz|vedle|včetně|kromě|mimo|místo|ohledně|jejíž|jehož'
const KTERY = 'kter(?:ý|á|é|ou|ého|ému|ém|ým|ých|ými|ej)|jenž|jehož|jejíž|jejichž'
const JOIN = 'že|protože|jestli|jestliže|pokud|když|kdyby|kdybych|kdybys|kdybychom|kdybyste|aby|abych|abys|abychom|abyste|zda|přestože|jelikož'
/** Čárky před spojkami, u kterých je pravidlo jednoznačné. */
export function commas(text: string) {
  const put = (words: string, free: string, t: string) => t.replace(new RegExp(`([${L}\\d%)“"]+)([ \\u00a0])(?=(?:${words})(?!${L}))`, 'giu'), (all, prev: string, gap, i: number) => {
    const before = t.slice(0, i).match(new RegExp(`(\\p{L}+) $`, 'u'))?.[1] ?? ''
    // „přesto, že“, „k tomu, aby“ čárku mají; „i když“, „jen aby“, „v které“ ne.
    if (new RegExp(`^(?:${free})$`, 'iu').test(prev) && !(prev.toLowerCase() === 'to' && /^(?:je|na|za|pro)$/iu.test(before))) return all
    return `${prev},${gap}`
  })
  // „o které“, „na kterém“: čárka patří už před předložku.
  text = text.replace(new RegExp(`([${L}\\d%)“"]+)([ \\u00a0])(?=(?:${PREP}) (?:${KTERY})(?!${L}))`, 'giu'), (all, prev: string, gap) => new RegExp(`^(?:a|i|ani|nebo|či|${PREP})$`, 'iu').test(prev) ? all : `${prev},${gap}`)
  return put(JOIN, FREE, put(KTERY, `${FREE}|${PREP}`, text))
}
/** Slova ke kontrole: bez adres, odkazů, zkratek velkými písmeny a kódů s číslicemi. */
export function spellable(text: string) {
  const out = new Set<string>()
  for (const chunk of text.match(/\S+/g) ?? []) {
    if (/[@\d_/\\]|:\/\/|www\.|\p{L}\.\p{L}/u.test(chunk)) continue
    for (const w of chunk.match(/\p{L}+/gu) ?? []) if (w.length > 1 && !/^(li|ti)$/i.test(w) && w !== w.toUpperCase()) out.add(w)
  }
  return [...out]
}
export interface Fixed { text: string; open: Record<string, string[]>; foreign: boolean }
/** Celá oprava. Jistá slova opraví, u nejistých vrátí návrhy. */
export async function fix(text: string, check: (words: string[]) => Promise<Checked>, known: (word: string) => boolean = () => false, whole = true): Promise<Fixed> {
  let out = tidyText(text, whole)
  const words = spellable(out).filter(w => !known(w)), bad = await check(words), wrong = Object.keys(bad).filter(w => words.includes(w)), open: Fixed['open'] = {}
  const foreign = words.length > 4 && wrong.length > words.length * 0.55 && wrong.filter(w => bad[w].sure).length < wrong.length * 0.6
  if (!foreign) {
    for (const w of wrong) {
      // Velké písmeno uprostřed věty bývá jméno.
      const name = w[0] !== w[0].toLowerCase() && new RegExp(`[${L},;][ \\u00a0]${w}(?!${L})`, 'u').test(out)
      if (bad[w].sure && !name) out = out.replace(new RegExp(`(^|[^${L}])${w}(?!${L})`, 'gu'), (_, pre) => pre + bad[w].list[0])
      else open[w] = bad[w].list
    }
    out = commas(tidyText(out, whole))
  }
  return { text: out, open, foreign }
}

// Úpravy

const LONG: Pair[] = [
  ['např\\.', 'například'], ['tzn\\.', 'to znamená'], ['tj\\.', 'to je'], ['atd\\.', 'a tak dále'], ['apod\\.', 'a podobně'], ['popř\\.', 'popřípadě'], ['příp\\.', 'případně'], ['resp\\.', 'respektive'], ['cca\\.?', 'přibližně'], ['mj\\.', 'mimo jiné'], ['vč\\.', 'včetně'], ['info', 'informace'], ['ok', 'v pořádku'],
]
const casual = (t: string) => /(^|[^\p{L}])(ahoj|čau|čus|nazdar|zdar|tě|tebe|tobě|tvůj|tvoje|tvou|máš|můžeš|víš|chceš|budeš|ozvi|pošli|měj)(?!\p{L})/iu.test(t)
const HELLO = /^\s*(dobrý|dobré|dobrá|vážen|ahoj|čau|čus|nazdar|zdrav|milý|milá|hezký den|hi|hello|dear)/i, BYE = /(s pozdravem|s přáním|s úctou|zdraví|hezký den|pěkný den|hezký zbytek|měj se|zatím ahoj)[^\n]*(\n[^\n]*){0,2}$/i
const parts = (t: string) => t.trim().split(/\n{2,}/)
/** Rozepíše zkratky a doplní oslovení, zdvořilé věty a rozloučení. Nová fakta si nevymýšlí. */
export function longer(text: string) {
  const you = casual(text), list = parts(swap(text.replace(/(atd|apod)\.(?=\s*$|\s*\n|\s+\p{Lu})/gu, '$1..'), LONG))
  let hello = you ? 'Ahoj,' : 'Dobrý den,', bye = ''
  if (HELLO.test(list[0])) {
    // Oslovení může být na vlastním řádku, nebo součástí první věty.
    const m = list[0].match(/^([^\n,]*,)\s*([\s\S]*)$/)
    if (m && m[1].length < 60) { hello = m[1]; list.shift(); if (m[2]) list.unshift(m[2]) }
    else hello = ''
  }
  if (list.length > 1 && BYE.test(list[list.length - 1]) && list[list.length - 1].length < 120) bye = list.pop()!
  const body = list.join('\n\n'), has = (re: RegExp) => re.test(body), extra: string[] = []
  const intro = has(/doufám, že se|jak se máš|jak se máte/i) ? '' : you ? 'doufám, že se máš dobře.' : 'doufám, že se máte dobře.'
  if (body.includes('?') && !has(/za odpověď|dej(te)? (mi )?vědět/i)) extra.push(you ? 'Dej mi prosím vědět, jakmile to půjde. Předem díky za odpověď.' : 'Dejte mi prosím vědět, jakmile to bude možné. Předem děkuji za odpověď.')
  else if (!has(/(předem|moc|velice)? ?(děkuj|dík)/i)) extra.push(you ? 'Předem díky za tvůj čas.' : 'Předem děkuji za váš čas.')
  if (!has(/neváhej|ozvi se|ozvěte se/i)) extra.push(you ? 'Kdyby bylo cokoli nejasné, klidně se ozvi.' : 'Pokud by bylo cokoli nejasné, neváhejte se mi ozvat.')
  // Bez vlastního oslovení se úvodní věta nedoplňuje, větný začátek by neseděl.
  const main = hello && intro ? `${intro}${body ? ` ${upper(body)}` : ''}` : body
  return [hello, main, extra.join(' '), bye].filter(Boolean).join('\n\n')
}
const FILLER = ['v podstatě', 'vlastně', 'tak nějak', 'jaksi', 'víceméně', 'takříkajíc', 'jak se říká', 'abych tak řekl[a]?', 'popravdě řečeno', 'popravdě', 'upřímně řečeno', 'upřímně', 'v každém případě', 'samozřejmě', 'pochopitelně', 'každopádně', 'opravdu', 'velmi', 'velice', 'docela', 'prostě', 'jednoduše řečeno', 'jak jistě víte', 'jak jistě víš', 'jak už jsem psal[a]?', 'jak jsem již zmínil[a]?']
const TIGHT: Pair[] = [
  ['v současné době', 'teď'], ['v tuto chvíli', 'teď'], ['v tomto okamžiku', 'teď'], ['v brzké době', 'brzy'], ['v průběhu', 'během'], ['z toho důvodu, že', 'protože'], ['vzhledem k tomu, že', 'protože'], ['z důvodu toho, že', 'protože'], ['v případě, že', 'pokud'], ['za předpokladu, že', 'pokud'],
  ['chtěl bych vás požádat o', 'prosím o'], ['chtěla bych vás požádat o', 'prosím o'], ['rád bych vás požádal o', 'prosím o'], ['ráda bych vás požádala o', 'prosím o'], ['dovoluji si vás požádat o', 'prosím o'], ['dovoluji si vám zaslat', 'posílám'], ['tímto vám zasílám', 'posílám'], ['v příloze této zprávy', 'v příloze'], ['provést kontrolu', 'zkontrolovat'], ['provést úhradu', 'uhradit'], ['přibližně', 'asi'], ['například', 'např.'], ['a tak dále', 'atd.'], ['a podobně', 'apod.'], ['to znamená', 'tzn.'],
].map(([a, b]) => [a, b] as Pair)
const POLITE = /(doufám, že se (máš|máte) (dobře|skvěle|fajn)|(pokud|kdyby) by(lo|ste| měl)[^.!?\n]*(neváhejte|ozvěte|ozvi)[^.!?\n]*|(v případě|máte-li|pokud máte)[^.!?\n]*neváhejte[^.!?\n]*|předem (velice |moc )?děkuji za (váš čas|pochopení)[^.!?\n]*|předem díky za tvůj čas)[.!]\s*/gi
/** Vypustí vycpávky a zdvořilostní věty, delší obraty nahradí kratšími. */
export function shorter(text: string) {
  let t = swap(text.replace(new RegExp(`, (?:${POLITE.source})`, 'gi'), '. ').replace(POLITE, ''), TIGHT)
  // Na začátku věty by po vypuštění neseděl slovosled, proto jen uprostřed.
  for (const f of FILLER) t = t.replace(new RegExp(`([${L}\\d]) ${f}(?!${L})`, 'giu'), '$1')
  return polish(t, text)
}
const REPHRASE: Pair[][] = [
  [['protože', 'jelikož'], ['jelikož', 'protože']], [['pokud(?! jde| možno)', 'jestliže'], ['jestliže', 'pokud']], [['ale', 'avšak'], ['avšak', 'ale']], [['také', 'rovněž'], ['taky', 'také'], ['rovněž', 'také']], [['děkuji za zprávu', 'děkuji, že jste se ozvali']],
  [['posílám', 'zasílám'], ['zasílám', 'posílám'], ['pošlu', 'zašlu'], ['zašlu', 'pošlu'], ['pošlete', 'zašlete'], ['zašlete', 'pošlete']], [['co nejdříve', 'v nejbližší době'], ['co nejdřív', 'v nejbližší době'], ['v nejbližší době', 'co nejdříve']], [['dejte mi vědět', 'napište mi'], ['dej mi vědět', 'napiš mi'], ['napište mi', 'dejte mi vědět'], ['napiš mi', 'dej mi vědět']],
  [['je potřeba', 'je třeba'], ['je třeba', 'je nutné'], ['je nutné', 'je potřeba']], [['myslím, že', 'podle mého názoru'], ['podle mě', 'podle mého názoru'], ['podle mého názoru', 'podle mě']], [['hned', 'ihned'], ['ihned', 'okamžitě']], [['asi(?= \\d)', 'přibližně'], ['přibližně', 'zhruba'], ['zhruba', 'přibližně']], [['znovu', 'opět'], ['opět', 'znovu']], [['nyní', 'teď'], ['teď', 'nyní']], [['proto(?!,)', 'z tohoto důvodu'], ['z tohoto důvodu', 'proto']], [['předem děkuji', 'děkuji předem'], ['děkuji předem', 'předem děkuji']],
]
/** Vymění běžné obraty za jiné se stejným významem. Každé místo se změní nejvýš jednou. */
export function rephrase(text: string) {
  const held: string[] = []
  let t = text
  for (const [from, to] of REPHRASE.flat().sort((a, b) => b[0].length - a[0].length)) t = swap(t, [[from, `\u0001${to}\u0002`]]).replace(/\u0001([^\u0001\u0002]*)\u0002/g, (_, x: string) => `\uE000${String.fromCharCode(0xE100 + held.push(x) - 1)}`)
  return t.replace(/\uE000([\uE100-\uF8FF])/g, (_, c: string) => held[c.charCodeAt(0) - 0xE100])
}
const FORMAL: Pair[] = [
  ['ahoj', 'dobrý den'], ['čau', 'dobrý den'], ['čus', 'dobrý den'], ['nazdar', 'dobrý den'], ['zdar', 'dobrý den'], ['díky moc', 'velice děkuji'], ['moc díky', 'velice děkuji'], ['díky', 'děkuji'], ['dík', 'děkuji'], ['děkuju', 'děkuji'], ['jo', 'ano'], ['jasně', 'samozřejmě'], ['ok', 'v pořádku'], ['fajn', 'dobře'], ['hele,?', ''], ['taky', 'také'], ['co nejdřív', 'co nejdříve'], ['můžu', 'mohu'], ['můžou', 'mohou'], ['potřebuju', 'potřebuji'], ['pracuju', 'pracuji'], ['mrknu', 'podívám se'], ['info', 'informace'], ['měj se( hezky)?', 's pozdravem'], ['mějte se( hezky)?', 's pozdravem'], ['teďka', 'nyní'], ['teď', 'nyní'], ['posílám', 'zasílám'],
]
const FRIENDLY: Pair[] = [
  ['vážený pane [^,\\n]+', 'ahoj'], ['vážená paní [^,\\n]+', 'ahoj'], ['vážení', 'ahoj'], ['dobrý den', 'ahoj'], ['velice děkuji', 'moc díky'], ['předem děkuji', 'předem díky'], ['děkuji', 'díky'], ['děkuju', 'díky'], ['s pozdravem', 'měj se hezky'], ['s úctou', 'měj se hezky'], ['zasílám', 'posílám'], ['nyní', 'teď'], ['také', 'taky'], ['mohu', 'můžu'], ['co nejdříve', 'co nejdřív'], ['v nejbližší době', 'co nejdřív'], ['rovněž', 'taky'], ['jelikož', 'protože'], ['avšak', 'ale'], ['potřebuji', 'potřebuju'],
]
/** Uklidí mezery a velká písmena po vypuštěných slovech. */
const polish = (t: string, was: string) => { const x = tidyText(t.replace(/^[ ,]+/gm, '').replace(/ +,/g, ','), /^\s*\p{Lu}/u.test(was)); return x.split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim() }

export interface Task { id: string; label: string; done: string; note?: string; run?: (text: string) => string }
export const TASKS: Task[] = [
  { id: 'fix', label: 'Opravit chyby', done: 'Opravený text' },
  { id: 'rephrase', label: 'Přeformulovat', done: 'Jiná formulace', run: rephrase },
  { id: 'longer', label: 'Prodloužit', done: 'Delší text', run: longer },
  { id: 'shorter', label: 'Zkrátit', done: 'Kratší text', run: shorter },
  { id: 'formal', label: 'Formálněji', done: 'Formálnější text', note: 'Tykání na vykání se samo nepřevede.', run: t => polish(swap(t, FORMAL), t) },
  { id: 'friendly', label: 'Přátelštěji', done: 'Přátelštější text', note: 'Vykání na tykání se samo nepřevede.', run: t => polish(swap(t, FRIENDLY).replace(/(ahoj)[, ]+ahoj/i, '$1'), t) },
]
export const LIMIT = 20_000

// Porovnání textů

export type Diff = { kind: 'same' | 'del' | 'add'; word: string }[]
/** Rozdíl po slovech (nejdelší společná posloupnost). */
export function diffWords(a: string[], b: string[]): Diff {
  const w = b.length + 1, t = new Uint16Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
  const out: Diff = []
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ kind: 'same', word: a[i] }); i++; j++ }
    else if (i < a.length && (j >= b.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) out.push({ kind: 'del', word: a[i++] })
    else out.push({ kind: 'add', word: b[j++] })
  }
  return out
}
export const words = (s: string) => s.match(/\S+/g) ?? []
/** Přenese opravená slova do původních kousků textu, takže tučné písmo, odkazy i odstavce zůstanou. */
export function patchTexts(texts: string[], after: string, breaks: boolean[] = []): string[] {
  // Slovo může být rozdělené do více kousků, třeba když je tučná jen jeho část.
  const parts: [number, number, number][][] = []
  let open = false
  texts.forEach((t, n) => {
    if (breaks[n]) open = false
    for (const m of t.matchAll(/\S+/g)) { const a = m.index!, piece: [number, number, number] = [n, a, a + m[0].length]; if (a === 0 && open) parts[parts.length - 1].push(piece); else parts.push([piece]) }
    if (t) open = !/\s$/.test(t)
  })
  const old = parts.map(p => p.map(([n, a, b]) => texts[n].slice(a, b)).join(''))
  const out: string[] = [], group = { del: [] as number[], add: [] as string[] }
  let lead = ''
  const flush = () => {
    const { del, add } = group
    if (del.length) del.forEach((d, k) => { out[d] = k < del.length - 1 ? add[k] ?? '' : add.slice(k).join(' ') })
    else if (add.length) { if (out.length) out[out.length - 1] += ` ${add.join(' ')}`; else lead = `${add.join(' ')} ` }
    group.del = []; group.add = []
  }
  for (const d of diffWords(old, words(after))) {
    if (d.kind === 'same') { flush(); out.push(d.word) } else if (d.kind === 'del') { group.del.push(out.length); out.push('') } else group.add.push(d.word)
  }
  flush()
  const next = [...texts]
  for (let i = parts.length - 1; i >= 0; i--) {
    let rest = (i === 0 ? lead : '') + out[i]
    if (rest === old[i]) continue
    for (let k = parts[i].length - 1; k >= 0; k--) {
      const [n, from, to] = parts[i][k], piece = texts[n].slice(from, to)
      // Nezměněný konec slova zůstane ve svém kousku, zbytek patří do prvního.
      const put = k === 0 ? rest : rest.endsWith(piece) ? piece : ''
      if (k > 0) rest = rest.slice(0, rest.length - put.length)
      let head = next[n].slice(0, from), tail = next[n].slice(to)
      // Po vypuštěném slově nezůstane dvojí mezera.
      if (!out[i]) { if (/^\s/.test(tail)) tail = tail.trimStart(); else head = head.trimEnd() }
      next[n] = head + put + tail
    }
  }
  return next
}
