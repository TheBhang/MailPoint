/** Volitelné doplňky: soubory se zprávami a odpověď v nepřítomnosti. */
export interface Away {
  on: boolean; from?: number; to?: number; subject: string; text: string
  /** Odpovídat jen lidem z kontaktů a z kterých účtů; prázdný seznam znamená všechny. */
  known: boolean; accounts: string[]
  /** Od kdy je odpověď zapnutá a komu už odešla. */
  since: number; told: Record<string, number>
}
export const AWAY: Away = { on: false, subject: 'Nejsem k dispozici', text: 'Dobrý den,\n\nděkuji za zprávu. Právě nejsem k dispozici, odpovím hned po návratu.\n\nTohle je automatická odpověď.', known: false, accounts: [], since: 0, told: {} }
/** Stejný člověk dostane odpověď nejvýš jednou za tolik dní. */
const PAUSE = 7 * 86_400_000
export const awayNow = (a: Away, now = Date.now()) => a.on && now >= (a.from ?? 0) && now < (a.to ?? Infinity)
export const awayOver = (a: Away, now = Date.now()) => a.on && !!a.to && now >= a.to
/** Patří zpráva do doby nepřítomnosti a čeká její autor na odpověď? */
export function awayFits(a: Away, m: { accountId: string; fromAddress: string; date: number; folder: string }, now = Date.now()) {
  const last = a.told[m.fromAddress.toLowerCase()] ?? 0
  return awayNow(a, now) && m.folder !== 'spam' && m.folder !== 'trash' && m.date >= Math.max(a.since, a.from ?? 0) - 60_000 && (!a.accounts.length || a.accounts.includes(m.accountId)) && now - last > PAUSE
}

/** Zprávy ze souboru .eml nebo .mbox. V souboru mbox začíná každá řádkem „From “. */
export function splitMail(data: Uint8Array): Uint8Array[] {
  const F = [70, 114, 111, 109, 32], NL = 10, CR = 13, GT = 62
  const from = (i: number) => F.every((c, k) => data[i + k] === c)
  if (!from(0)) return data.length ? [data] : []
  const starts: number[] = []
  for (let i = 0; i < data.length; i = next(data, i)) {
    // Oddělovač je jen za prázdným řádkem, jinak je to věta ve zprávě.
    const blank = i === 0 || data[i - 1] === NL && (data[i - 2] === NL || data[i - 2] === CR && data[i - 3] === NL)
    if (blank && from(i)) starts.push(i)
  }
  return starts.map((s, n) => {
    const part = data.subarray(next(data, s), starts[n + 1] ?? data.length), out = new Uint8Array(part.length)
    let len = 0
    for (let i = 0; i < part.length;) {
      const end = next(part, i); let k = i
      while (part[k] === GT) k++
      if (k > i && F.every((c, x) => part[k + x] === c)) i++
      out.set(part.subarray(i, end), len); len += end - i; i = end
    }
    while (len > 1 && out[len - 1] === NL && (out[len - 2] === NL || out[len - 2] === CR && out[len - 3] === NL)) len -= out[len - 2] === CR ? 2 : 1
    return out.subarray(0, len)
  }).filter(x => x.length)
}
const next = (d: Uint8Array, i: number) => { const n = d.indexOf(10, i); return n < 0 ? d.length : n + 1 }
export function base64(d: Uint8Array) { let s = ''; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000)); return btoa(s) }
/** Rozdělí zprávy do dávek, aby se velký soubor neposílal najednou. */
export function batches(l: Uint8Array[], bytes = 4 << 20, count = 40) {
  const out: Uint8Array[][] = []; let size = Infinity
  for (const x of l) { if (size + x.length > bytes || out[out.length - 1].length >= count) { out.push([]); size = 0 } out[out.length - 1].push(x); size += x.length }
  return out
}
