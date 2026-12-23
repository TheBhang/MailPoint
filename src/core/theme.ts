/** Motiv mění rozložení a ovládání, barvy se v každém motivu nastavují zvlášť. */
export type Look = 'classic' | 'clean' | 'tech' | 'focus'
export type Mode = 'dark' | 'light' | 'auto'
/** `tint` určuje jen nádech pozadí, světlost řídí režim, aby text zůstal čitelný. */
export interface Colors { mode: Mode; acc: string; tint: string }
export interface Appearance { look: Look; colors: Partial<Record<Look, Colors>>; v?: number }

/** Společné barvy s FakturPointem. Světlá podoba je krémová a tmavá modrá, proto nejde odvodit z jednoho nádechu. */
export const POINT = { acc: '#bf805b', tint: '#172438' }
const POINT_DARK = { side: '#0c141f', bg: '#101925', panel: '#172438', card: '#142030', read: '#1b2a40', ctl: '#213049', hover: '#293647', line: '#35404e', text: '#f7f1e9' }
const POINT_LIGHT = { side: '#efe8df', bg: '#f7f3ed', panel: '#fffdfa', card: '#fffdfa', read: '#f9f4ed', ctl: '#fffdfa', hover: '#eee4d9', line: '#ddd3c7', text: '#172438' }

export const LOOKS: { id: Look; name: string; text: string; colors: Colors }[] = [
  { id: 'classic', name: 'Klasický', text: 'Lišta se všemi akcemi a tři sloupce jako v eM Clientu.', colors: { mode: 'auto', ...POINT } },
  { id: 'clean', name: 'Čistý', text: 'Bez lišty. Akce jsou u zprávy, seznam má ukázky textu.', colors: { mode: 'auto', ...POINT } },
  { id: 'tech', name: 'Technický', text: 'Hustá tabulka, zpráva pod ní, zkratky a stavový řádek.', colors: { mode: 'auto', ...POINT } },
  { id: 'focus', name: 'Soustředěný', text: 'Seznam přes celé okno, zpráva se otevře místo něj.', colors: { mode: 'auto', ...POINT } },
]
export const PALETTES: { name: string; acc: string; tint: string }[] = [
  { name: 'Point', ...POINT }, { name: 'Smaragd', acc: '#2bb3a3', tint: '#1b1c20' }, { name: 'Modrá', acc: '#3f6fe8', tint: '#1c2436' }, { name: 'Levandule', acc: '#a48bf2', tint: '#1e1a2a' }, { name: 'Malina', acc: '#e0527d', tint: '#26171e' },
  { name: 'Cihla', acc: '#d8613c', tint: '#241a17' }, { name: 'Jantar', acc: '#e8a33d', tint: '#1d1f21' }, { name: 'Les', acc: '#63b35c', tint: '#17211a' }, { name: 'Grafit', acc: '#9aa3ad', tint: '#1c1c1c' },
]
const HEX = /^#[0-9a-f]{6}$/i
export const lookInfo = (id: Look) => LOOKS.find(l => l.id === id) ?? LOOKS[0]
export const colorsOf = (a: Appearance): Colors => a.colors[a.look] ?? lookInfo(a.look).colors

/** Poškozené nebo starší nastavení nesmí aplikaci zastavit. Uložené z doby před barvami Point na ně jednou přejde, světlost zůstane. */
export function readAppearance(raw: string | null, old?: string | null): Appearance {
  const a: Appearance = { look: 'classic', colors: {}, v: 2 }
  if (old === 'light') a.colors.classic = { ...POINT, mode: 'light' }
  try {
    const v = JSON.parse(raw ?? '') as Appearance
    if (LOOKS.some(l => l.id === v.look)) a.look = v.look
    for (const { id } of LOOKS) { const c = v.colors?.[id]; if (c && HEX.test(c.acc) && HEX.test(c.tint) && ['dark', 'light', 'auto'].includes(c.mode)) a.colors[id] = { mode: c.mode, ...(v.v === 2 ? { acc: c.acc, tint: c.tint } : POINT) } }
  } catch { /* výchozí vzhled */ }
  return a
}

type Rgb = [number, number, number]
const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as Rgb
const hex = (c: number[]) => '#' + c.map(x => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')
const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * k)) }
function hsl(h: string): Rgb {
  const [r, g, b] = rgb(h).map(x => x / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2
  if (!d) return [0, 0, l]
  const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [hue * 60, d / (1 - Math.abs(2 * l - 1)), l]
}
function fromHsl(h: number, s: number, l: number) {
  const a = s * Math.min(l, 1 - l), f = (n: number) => { const k = (n + h / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) }
  return hex([f(0), f(8), f(4)])
}
const lum = (h: string) => { const [r, g, b] = rgb(h).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }
/** Posune světlost barvy, dokud není na všech podkladech čitelná (4,5 : 1). */
function readable(color: string, on: string[], dark: boolean) {
  const [h, s, l] = hsl(color)
  for (let i = l; i >= 0 && i <= 1; i += dark ? .02 : -.02) { const c = fromHsl(h, s, i); if (on.every(b => contrast(c, b) >= 4.5)) return c }
  return dark ? '#ffffff' : '#000000'
}

export function derive({ acc, tint }: Pick<Colors, 'acc' | 'tint'>, dark: boolean): Record<string, string> {
  const point = acc === POINT.acc && tint === POINT.tint
  if (point) acc = dark ? '#d69a6c' : '#8d4c2e'
  const [h, sat] = hsl(tint), s = Math.min(sat, dark ? .38 : .5), c = (l: number, k = 1) => fromHsl(h, s * k, l / 100)
  const v: Record<string, string> = point ? { ...(dark ? POINT_DARK : POINT_LIGHT) } : dark
    ? { side: c(7.5), bg: c(11), panel: c(12.8), card: c(11.5), read: c(16), ctl: c(18), hover: c(21.5), line: c(24), text: c(93, .4) }
    : { side: c(92), bg: c(95.5), panel: '#ffffff', card: '#ffffff', read: c(94), ctl: '#ffffff', hover: c(89), line: c(83), text: c(12) }
  v.on = mix(v.panel, acc, dark ? .24 : .16)
  const under = [v.side, v.bg, v.panel, v.read, v.ctl, v.hover, v.on]
  v.dim = readable(point ? dark ? '#b6ada4' : '#6a625c' : c(dark ? 64 : 40, .5), under, dark)
  v.ink = readable(acc, under, dark)
  v.red = readable(dark ? '#ff7b72' : '#c4302b', under, dark)
  v.acc = acc
  v.acctext = contrast(acc, '#ffffff') >= 4.5 ? '#ffffff' : contrast(acc, '#0b0d10') >= 4.5 ? '#0b0d10' : '#000000'
  return v
}
