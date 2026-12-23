import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { FOLDERS, type Role } from './core/types'
import { colorsOf, derive, lookInfo, LOOKS, PALETTES, type Colors, type Look, type Mode } from './core/theme'
import { getAppearance, isDark, isPhone, Modal, setAppearance, store, useStore } from './ui'

const setLook = (look: Look) => setAppearance({ ...getAppearance(), look })
const setColors = (c: Partial<Colors>) => { const a = getAppearance(); setAppearance({ ...a, colors: { ...a.colors, [a.look]: { ...colorsOf(a), ...c } } }) }

/** Zmenšené rozložení motivu ve skutečných barvách, které v něm má uživatel nastavené. */
function Preview({ look }: { look: Look }) {
  const c = getAppearance().colors[look] ?? lookInfo(look).colors, v = derive(c, isDark(c.mode))
  const bar = (x: number, y: number, w: number, fill = v.dim, h = 3) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx={look === 'tech' ? 0 : h / 2} fill={fill} />
  const rows = (x: number, y: number, w: number, step: number, n: number) => [...Array(n)].map((_, i) => bar(x, y + i * step, w * [.9, .7, .8, .6, .85][i % 5], i ? v.dim : v.text))
  return <svg viewBox="0 0 150 92" aria-hidden><rect width="150" height="92" fill={v.bg} />
    {look === 'classic' && <>{bar(4, 5, 16, v.acc, 7)}{[24, 40, 56, 72, 88, 104].map(x => bar(x, 5, 13, v.ctl, 7))}<rect y="16" width="28" height="76" fill={v.side} />{rows(5, 22, 18, 9, 7)}<rect x="28" y="16" width="42" height="76" fill={v.panel} /><rect x="28" y="28" width="42" height="11" fill={v.on} />{rows(33, 21, 30, 11, 6)}<rect x="76" y="34" width="68" height="52" rx="3" fill={v.card} stroke={v.line} />{bar(76, 22, 40, v.text, 4)}{rows(82, 42, 54, 8, 5)}</>}
    {look === 'clean' && <>{bar(6, 8, 24, v.acc, 9)}{rows(8, 26, 18, 10, 5)}<rect x="36" y="8" width="46" height="78" rx="5" fill={v.panel} />{[0, 1, 2].map(i => <g key={i}>{bar(42, 16 + i * 24, 24, v.text)}{bar(42, 22 + i * 24, 34)}{bar(42, 28 + i * 24, 30, v.line)}</g>)}<rect x="87" y="8" width="57" height="78" rx="5" fill={v.panel} />{bar(94, 17, 32, v.text, 4)}{rows(94, 28, 42, 8, 4)}<rect x="97" y="70" width="37" height="10" rx="5" fill={v.on} /><circle cx="104" cy="75" r="3" fill={v.acc} /></>}
    {look === 'tech' && <><rect width="150" height="9" fill={v.side} />{bar(4, 3, 10, v.acc)}{[20, 36, 52, 68, 84].map(x => bar(x, 3, 11))}<rect y="9" width="28" height="76" fill={v.side} />{rows(4, 14, 18, 6, 10)}<rect x="28" y="19" width="122" height="6" fill={v.on} />{[...Array(6)].map((_, i) => <g key={i}>{bar(32, 14.5 + i * 6, 16, i === 1 ? v.ink : v.dim, 2)}{bar(54, 14.5 + i * 6, 62 - i * 5, v.text, 2)}{bar(134, 14.5 + i * 6, 12, v.dim, 2)}</g>)}<path d="M28 50H150M28 9V85M0 85H150" stroke={v.line} />{rows(32, 56, 90, 6, 4)}{bar(4, 87.5, 40, v.ink, 2)}</>}
    {look === 'focus' && <>{bar(8, 7, 8)}{bar(116, 5, 26, v.acc, 8)}{bar(30, 21, 34, v.text, 5)}{[...Array(5)].map((_, i) => <g key={i}>{bar(30, 35 + i * 11, 17, i ? v.dim : v.text)}{bar(53, 35 + i * 11, 48 - i * 4, i ? v.dim : v.text)}{bar(112, 35 + i * 11, 9)}</g>)}</>}
  </svg>
}

export function LookDialog() {
  const s = useStore(), a = getAppearance(), c = colorsOf(a), info = lookInfo(a.look)
  const same = (p: { acc: string; tint: string }) => p.acc === c.acc && p.tint === c.tint
  const modes: [Mode, string][] = [['light', 'Světlý'], ['dark', 'Tmavý'], ['auto', 'Podle systému']]
  return <Modal title="Motiv a barvy" wide clear close={() => s.set({ dialog: undefined })}>
    <div className="looks" role="radiogroup" aria-label="Motiv">{LOOKS.map(l => <button key={l.id} role="radio" aria-checked={l.id === a.look} className={l.id === a.look ? 'on' : ''} onClick={() => setLook(l.id)}>
      <Preview look={l.id} /><strong>{l.name}</strong><span className="dim">{l.text}</span></button>)}</div>
    {isPhone() && <p className="dim">V úzkém okně se mění jen barvy. Rozložení motivu uvidíš po rozšíření okna.</p>}
    <h3>Barvy motivu {info.name}</h3>
    <div className="seg" role="radiogroup" aria-label="Světlost">{modes.map(([id, name]) => <button key={id} role="radio" aria-checked={c.mode === id} className={c.mode === id ? 'on' : ''} onClick={() => setColors({ mode: id })}>{name}</button>)}</div>
    <div className="swatches">{PALETTES.map(p => { const v = derive(p, isDark(c.mode)); return <button key={p.name} aria-pressed={same(p)} className={same(p) ? 'on' : ''} onClick={() => setColors({ acc: p.acc, tint: p.tint })}><i style={{ background: `linear-gradient(90deg, ${v.acc} 50%, ${v.read} 50%)` }} />{p.name}</button> })}</div>
    <div className="line"><label className="inline"><input type="color" value={c.acc} onChange={e => setColors({ acc: e.target.value })} />Hlavní barva</label>
      <label className="inline"><input type="color" value={c.tint} onChange={e => setColors({ tint: e.target.value })} />Nádech pozadí</label></div>
    <p className="dim">Každý motiv si pamatuje vlastní barvy. Odstín textu se upraví sám, aby zůstal čitelný.</p>
    <footer><button className="btn" onClick={() => { const { [a.look]: _, ...colors } = a.colors; setAppearance({ ...a, colors }) }}><RotateCcw size={14} />Původní barvy</button><button className="btn primary" onClick={() => s.set({ dialog: undefined })}>Hotovo</button></footer>
  </Modal>
}

const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
interface Command { name: string; key?: string; run: () => void }
function commands(): Command[] {
  const s = store, ids = s.ui.selection, m = s.current, mail = { section: 'mail' as const, selection: [], filter: 'all' as const }
  return [
    ...(m ? [{ name: 'Odpovědět', key: 'R', run: () => s.respond('reply', m) }, { name: 'Odpovědět všem', key: 'A', run: () => s.respond('all', m) }, { name: 'Přeposlat', key: 'F', run: () => s.respond('forward', m) }] : []),
    ...(ids.length ? [{ name: 'Archivovat', key: 'E', run: () => s.move(ids, 'archive', !isPhone()) }, { name: 'Přesunout do složky…', key: 'M', run: () => s.set({ moving: ids }) }, { name: 'Smazat', key: 'Del', run: () => s.trash(ids, !isPhone()) },
      { name: 'Přepnout příznak', run: () => s.toggle(ids, 'flagged') }, { name: 'Přepnout přečtené', run: () => s.toggle(ids, 'unread') }, { name: 'Připnout nebo odepnout', run: () => s.toggle(ids, 'pinned') },
      ...s.data.labels.map(l => ({ name: `Štítek: ${l.name}`, run: () => s.toggleLabel(l.id, ids) }))] : []),
    { name: 'Nová zpráva', key: 'N', run: () => { s.set({ section: 'mail' }); s.newDraft() } }, { name: 'Nová událost', run: () => s.newEvent() }, { name: 'Obnovit poštu', run: () => void s.refresh() },
    { name: 'Přejít: Vše doručené', run: () => s.set({ ...mail, view: 'all' }) }, { name: 'Přejít: Nepřečtené', run: () => s.set({ ...mail, view: 'unread' }) }, { name: 'Přejít: S příznakem', run: () => s.set({ ...mail, view: 'flagged' }) }, { name: 'Přejít: Odložené', run: () => s.set({ ...mail, view: 'snoozed' }) },
    { name: 'Přejít: Kalendář', run: () => s.set({ section: 'calendar' }) }, { name: 'Přejít: Úkoly', run: () => s.set({ section: 'tasks' }) },
    ...s.data.accounts.flatMap(a => [...(Object.keys(FOLDERS) as Role[]).map(f => [f as string, FOLDERS[f]]), ...(s.data.folders ?? []).filter(f => f.accountId === a.id && f.key.startsWith('x:')).map(f => [f.key, f.title])]
      .map(([key, title]) => ({ name: `Přejít: ${a.name} / ${title}`, run: () => s.set({ ...mail, view: `folder:${a.id}:${key}` }) }))),
    ...LOOKS.map(l => ({ name: `Motiv: ${l.name}`, run: () => setLook(l.id) })), { name: 'Motiv a barvy…', run: () => s.set({ dialog: 'look' }) },
    { name: 'Účty…', run: () => s.set({ dialog: 'accounts' }) }, { name: 'Pravidla…', run: () => s.set({ dialog: 'rules' }) }, { name: 'Štítky…', run: () => s.set({ dialog: 'labels' }) }, { name: 'Nastavení…', key: '⌘,', run: () => s.set({ dialog: 'settings' }) },
  ]
}
/** Všechny příkazy na jednom místě: ⌘K nebo Ctrl+K. */
export function Commands() {
  const s = useStore(), [q, setQ] = useState(''), [at, setAt] = useState(0), box = useRef<HTMLDivElement>(null)
  const words = fold(q).split(/\s+/).filter(Boolean), list = commands().filter(c => { const n = fold(c.name); return words.every(w => n.includes(w)) })
  const run = (c?: Command) => { if (c) { s.set({ dialog: undefined }); c.run() } }
  useEffect(() => { box.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }) }, [at, q])
  return <Modal title="Příkazy" close={() => s.set({ dialog: undefined })}>
    <input aria-label="Najít příkaz" placeholder="Co chceš udělat?" value={q} onChange={e => { setQ(e.target.value); setAt(0) }} onKeyDown={e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.min(list.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))) }
      if (e.key === 'Enter') { e.preventDefault(); run(list[at]) }
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); s.set({ dialog: undefined }) }
    }} />
    <div className="targets" ref={box}>{list.map((c, i) => <button key={c.name} className={i === at ? 'on' : ''} onClick={() => run(c)}><span className="grow">{c.name}</span>{c.key && <kbd>{c.key}</kbd>}</button>)}{!list.length && <p className="empty">Takový příkaz tu není.</p>}</div>
  </Modal>
}

export function StatusBar() {
  const s = useStore(), n = s.ui.selection.length, list = s.visible, unread = list.filter(m => m.unread).length
  return <footer className="status"><span>{s.ui.section === 'mail' ? s.title() : s.ui.section === 'calendar' ? 'Kalendář' : 'Úkoly'}</span>
    {s.ui.section === 'mail' && <><span>zpráv {list.length}</span><span>nepřečtených {unread}</span>{n > 0 && <span>vybráno {n}</span>}</>}
    <span className="grow" /><span>{s.ui.problems.length ? 'chyba spojení' : s.ui.syncing ? 'stahuji poštu' : s.live ? 'spojeno' : 'ukázka'}</span>
    <button onClick={() => s.set({ dialog: 'commands' })}><kbd>{navigator.userAgent.includes('Mac') ? '⌘K' : 'Ctrl+K'}</kbd> příkazy</button></footer>
}
