import { fold, unfold } from './calendar'
import { uid, type Person } from './types'

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const MAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/
/** Samotná adresa z tvaru „Jméno <adresa>“. */
export const bare = (s: string) => (s.match(/<([^<>]+)>\s*$/)?.[1] ?? s).trim().toLowerCase()
const uniq = (l: string[]) => [...new Set(l.map(x => x.trim()).filter(Boolean))]
const make = (name: string, emails: string[], phones: string[], company = '', note = ''): Person | undefined => {
  const mails = uniq(emails.map(bare)).filter(x => MAIL.test(x)), title = name.replace(/\s+/g, ' ').trim()
  if (!mails.length && !title) return
  return { id: uid(), name: title || mails[0], emails: mails, phone: uniq(phones).join(', '), company: company.trim(), note: note.trim() }
}

function vcards(text: string): Person[] {
  // Měkké konce řádků ze starých vizitek a zalomené řádky se nejdřív spojí.
  const lines = text.replace(/=\r?\n(?!BEGIN:|END:)/g, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/), out: Person[] = []
  let cur: { fn: string; n: string; mails: string[]; phones: string[]; org: string; note: string; uid?: string; groups: string[] } | undefined
  const parts = (v: string) => v.replace(/\\;/g, '\u0001').split(';').map(x => x.replace(/\u0001/g, '\\;'))
  const clean = (v: string) => v.replace(/\\n/gi, '\n').replace(/\\([,;:\\])/g, '$1')
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) { cur = { fn: '', n: '', mails: [], phones: [], org: '', note: '', groups: [] }; continue }
    if (!cur) continue
    if (/^END:VCARD/i.test(line)) { const p = make(cur.fn || cur.n || cur.org, cur.mails, cur.phones, cur.org, cur.note); if (p) out.push({ ...p, ...(cur.uid && { uid: cur.uid }), ...(cur.groups.length && { groups: uniq(cur.groups) }) }); cur = undefined; continue }
    const m = line.match(/^(?:[\w-]+\.)?([A-Z-]+)((?:;(?:[^:"]|"[^"]*")*)?):(.*)$/i)
    if (!m) continue
    const v = /QUOTED-PRINTABLE/i.test(m[2]) ? decodeQP(m[3], /CHARSET=([\w-]+)/i.exec(m[2])?.[1]) : m[3]
    switch (m[1].toUpperCase()) {
      case 'FN': cur.fn = clean(v); break
      case 'N': { const [last = '', first = '', mid = '', pre = '', post = ''] = parts(v).map(clean); cur.n = [pre, first, mid, last].filter(Boolean).join(' ') + (post && `, ${post}`); break }
      case 'EMAIL': cur.mails.push(clean(v)); break
      case 'TEL': cur.phones.push(clean(v).replace(/^tel:/i, '')); break
      case 'ORG': cur.org = parts(v).map(clean).filter(Boolean).join(', '); break
      case 'UID': cur.uid = v.trim(); break
      case 'CATEGORIES': cur.groups.push(...v.replace(/\\,/g, '\u0001').split(',').map(x => clean(x.replace(/\u0001/g, ',')))); break
      case 'NOTE': cur.note = clean(v)
    }
  }
  return out
}
function decodeQP(s: string, charset = 'utf-8') {
  const bytes = Uint8Array.from([...s.replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))].map(c => c.charCodeAt(0)))
  try { return new TextDecoder(charset).decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}

/** Tabulka oddělená čárkou, středníkem nebo tabulátorem, i s uvozovkami. */
export function table(text: string): string[][] {
  const head = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0], count = (c: string) => head.split(c).length
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0], rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) { if (c !== '"') cell += c; else if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
    else if (c === '"' && !cell) quoted = true
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(r => r.some(x => x.trim()))
}
function csv(text: string): Person[] {
  const [head = [], ...rows] = table(text), names = head.map(h => plain(h).trim())
  const find = (re: RegExp, not?: RegExp) => names.flatMap((n, i) => re.test(n) && !not?.test(n) ? [i] : [])
  const full = find(/^(name|display name|full name|file as|jmeno a prijmeni|cele jmeno|zobrazovane jmeno|zobrazit jako)$/), first = find(/^(first|given) name$|^(krestni )?jmeno$/), middle = find(/^(middle|additional) name$|^druhe jmeno$/), last = find(/^(last|family) name$|^surname$|^prijmeni$/)
  const mails = find(/e-?mail/, /type|typ|label|display|zobraz|jmeno|name/), phones = find(/phone|telefon|mobil/, /type|typ|label|phonetic/), org = find(/^company$|^organi[sz]ation( \d+ - )?( ?name)?$|^spolecnost$|^firma$|^organizace$/), note = find(/^notes?$|^poznamk[ay]$/)
  if (!mails.length && !phones.length) return []
  return rows.flatMap(r => {
    const get = (l: number[]) => l.map(i => r[i]?.trim() ?? '').filter(Boolean)
    const parted = [...get(first), ...get(middle), ...get(last)].join(' ')
    return make(parted || get(full)[0] || get(org)[0] || '', get(mails).flatMap(x => x.split(/\s*(?::::|[,;])\s*/)), get(phones).flatMap(x => x.split(/\s*:::\s*/)), get(org)[0], get(note)[0]) ?? []
  })
}
/** Vizitky .vcf nebo tabulka .csv z Googlu, Outlooku a eM Clientu. */
export const parseContacts = (text: string): Person[] => /BEGIN:VCARD/i.test(text) ? vcards(text) : csv(text)
/** Starší programy ukládají česky ve Windows-1250. */
export function decodeText(data: ArrayBuffer) {
  const b = new Uint8Array(data)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return new TextDecoder('windows-1250').decode(b) }
}
/** Stejného člověka pozná podle adresy, u záznamů bez adresy podle jména. Vyplněné údaje nepřepíše. */
export function mergePeople(mine: Person[], add: Person[]): { people: Person[]; created: number; updated: number } {
  const people = [...mine], mails = new Map<string, number>(), names = new Map<string, number>()
  const note = (p: Person, i: number) => { p.emails.forEach(e => mails.set(e, i)); if (!p.emails.length) names.set(plain(p.name), i) }
  people.forEach(note)
  let created = 0
  const touched = new Set<number>()
  for (const p of add) {
    const i = p.emails.map(e => mails.get(e)).find(x => x !== undefined) ?? (p.emails.length ? undefined : names.get(plain(p.name)))
    if (i === undefined) { note(p, people.push(p) - 1); created++; continue }
    const old = people[i], groups = uniq([...old.groups ?? [], ...p.groups ?? []]), next: Person = {
      ...old, ...(groups.length && { groups }), name: old.emails.includes(old.name) ? p.name : old.name, emails: uniq([...old.emails, ...p.emails]), phone: uniq(`${old.phone ?? ''},${p.phone ?? ''}`.split(',')).join(', '),
      company: old.company || p.company, note: old.note || p.note,
    }
    if (JSON.stringify(next) !== JSON.stringify(old)) { if (i < mine.length) touched.add(i); people[i] = next; note(next, i) }
  }
  return { people, created, updated: touched.size }
}
const esc = (s: string) => s.replace(/([\\,;])/g, '\\$1').replace(/\r?\n/g, '\\n')
const nameLines = (p: Person) => { const w = p.name.split(' '), last = w.length > 1 ? w.pop()! : ''; return [`FN:${esc(p.name)}`, `N:${esc(last)};${esc(w.join(' '))};;;`] }
const mailLine = (e: string) => `EMAIL;TYPE=INTERNET:${esc(e)}`, phones = (p: Person) => (p.phone ?? '').split(',').map(x => x.trim()).filter(Boolean), telLine = (x: string) => `TEL:${esc(x)}`
const orgLine = (p: Person) => p.company ? [`ORG:${esc(p.company)}`] : [], noteLine = (p: Person) => p.note ? [`NOTE:${esc(p.note)}`] : [], groupLine = (p: Person) => p.groups?.length ? [`CATEGORIES:${p.groups.map(esc).join(',')}`] : []
export const toVcf = (people: Person[]) => fold(people.flatMap(p => ['BEGIN:VCARD', 'VERSION:3.0', ...(p.uid ? [`UID:${p.uid}`] : []), ...nameLines(p), ...p.emails.map(mailLine), ...phones(p).map(telLine), ...orgLine(p), ...noteLine(p), ...groupLine(p), 'END:VCARD']))

/** Údaje, které se se serverem porovnávají. */
export const personKey = (p: Person) => JSON.stringify([p.name, [...p.emails].sort(), phones(p).sort(), p.company ?? '', p.note ?? '', [...p.groups ?? []].sort()])
/** Vizitka ze serveru. Skupiny iCloudu nejsou lidé, proto se vynechají. */
export const parseCard = (text: string): Person | undefined => /^(X-ADDRESSBOOKSERVER-)?KIND:group\s*$/im.test(text) ? undefined : vcards(text)[0]
/** Změní v původní vizitce jen upravené údaje. Fotka, adresy a narozeniny zůstanou. */
export function patchCard(raw: string, p: Person): string {
  const old = parseCard(raw)
  if (!old) return toVcf([p])
  const add: string[] = [], drop = new Set<string>(), mails = new Set(p.emails), tels = new Set(phones(p)), groups = new Set<string>()
  if (p.name !== old.name) { drop.add('FN').add('N'); add.push(...nameLines(p)) }
  for (const [k, f] of [['ORG', orgLine], ['NOTE', noteLine], ['CATEGORIES', groupLine]] as const) if (f(p).join() !== f(old).join()) { drop.add(k); add.push(...f(p)) }
  const keep = unfold(raw).filter(line => {
    const m = line.match(/^(?:([\w-]+)\.)?([A-Z-]+)[;:]/i), k = m?.[2].toUpperCase() ?? ''
    if (k !== 'EMAIL' && k !== 'TEL') return !drop.has(k)
    const one = vcards(`BEGIN:VCARD\nFN:x\n${line}\nEND:VCARD`)[0], stay = k === 'EMAIL' ? one.emails.some(e => mails.delete(e)) : phones(one).some(t => tels.delete(t))
    if (!stay && m?.[1]) groups.add(m[1].toLowerCase())
    return stay
  }).filter(line => !groups.has(line.match(/^([\w-]+)\./)?.[1].toLowerCase() ?? ''))
  add.push(...[...mails].map(mailLine), ...[...tels].map(telLine))
  keep.splice(keep.findIndex(l => /^END:VCARD/i.test(l)), 0, ...add)
  return fold(keep)
}
