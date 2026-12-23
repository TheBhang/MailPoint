import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Bell, BookOpen, CalendarDays, CircleUser, Download, FileText, Info, Keyboard, ListChecks, Palette, PenLine, Plus, Settings as Gear, SpellCheck, Signature as Sign, Tag, Trash2, Upload, X } from 'lucide-react'
import { Accounts } from './Accounts'
import { Editor } from './Compose'
import { MODELS, pickModel, type AiStatus } from './core/model'
import { FONTS, OPTIONS, type Options } from './core/options'
import type { Dialog } from './core/store'
import { uid } from './core/types'
import { LookPage } from './Look'
import { Labels, Rules } from './Panels'
import { cleanHtml, prefs, store, useStore } from './ui'

declare const __VERSION__: string
type Page = Exclude<Dialog, 'commands'>
export const PAGES: [Page, string, typeof Gear, string?][] = [
  ['settings', 'Obecné', Gear], ['look', 'Motiv a barvy', Palette], ['accounts', 'Účty', CircleUser],
  ['read', 'Seznam a čtení', BookOpen, 'Pošta'], ['write', 'Psaní a odesílání', PenLine], ['signatures', 'Podpisy', Sign], ['templates', 'Šablony', FileText], ['words', 'Úpravy textu', SpellCheck], ['rules', 'Pravidla', ListChecks], ['labels', 'Štítky', Tag],
  ['notify', 'Oznámení', Bell, 'Ostatní'], ['calendar', 'Kalendář', CalendarDays], ['keys', 'Klávesové zkratky', Keyboard], ['backup', 'Záloha nastavení', Archive], ['about', 'O aplikaci', Info],
]

function Row({ name, note, children }: { name: string; note?: string; children: ReactNode }) {
  return <label className="set"><span>{name}{note && <small>{note}</small>}</span>{children}</label>
}
type Keys<T> = { [K in keyof Options]: Options[K] extends T ? K : never }[keyof Options]
const Toggle = ({ k, name, note }: { k: Keys<boolean>; name: string; note?: string }) => <Row name={name} note={note}><input type="checkbox" role="switch" className="switch" checked={store.opt(k)} onChange={e => store.setOpt(k, e.target.checked)} /></Row>
function Choice<K extends Keys<string | number>>({ k, name, note, list }: { k: K; name: string; note?: string; list: [Options[K], string][] }) {
  return <Row name={name} note={note}><select value={String(store.opt(k))} onChange={e => store.setOpt(k, (typeof OPTIONS[k] === 'number' ? +e.target.value : e.target.value) as Options[K])}>{list.map(([v, t]) => <option key={String(v)} value={String(v)}>{t}</option>)}</select></Row>
}

function General() {
  const s = useStore()
  return <>
    <Choice k="start" name="Po spuštění otevřít" list={[['all', 'Vše doručené'], ['unread', 'Nepřečtené'], ['calendar', 'Kalendář'], ['tasks', 'Úkoly']]} />
    <Choice k="syncMinutes" name="Kontrolovat poštu" note="Doručená pošta obvykle dorazí hned i mezi kontrolami." list={[[1, 'Každou minutu'], [2, 'Každé 2 minuty'], [5, 'Každých 5 minut'], [15, 'Každých 15 minut'], [30, 'Každých 30 minut']]} />
    <Toggle k="askTrash" name="Ptát se před přesunem do koše" note="Trvalé smazání se potvrzuje vždy." />
    <Choice k="controls" name="Velikost tlačítek" list={[['normal', 'Běžná'], ['large', 'Velká']]} />
    <Choice k="zoom" name="Velikost celé aplikace" note="Také ⌘/Ctrl a plus, minus nebo nula." list={[[80, '80 %'], [90, '90 %'], [100, '100 %'], [110, '110 %'], [120, '120 %'], [130, '130 %'], [140, '140 %'], [150, '150 %']]} />
    {!s.live && <footer><button className="btn danger" onClick={() => s.set({ dialog: undefined, ask: { title: 'Obnovit ukázková data?', text: 'Všechny úpravy, koncepty, úkoly a události v této ukázce se smažou.', label: 'Obnovit', run: () => s.reset() } })}>Obnovit ukázková data…</button></footer>}
  </>
}
function Reading() {
  const trusted = prefs.get('trusted').split('\n').filter(Boolean)
  return <>
    <h3>Seznam zpráv</h3>
    <Choice k="density" name="Hustota seznamu" list={[['compact', 'Hustý'], ['normal', 'Běžný'], ['spacious', 'Vzdušný']]} />
    <Toggle k="avatars" name="Kolečka s iniciálami" note="Technický a Soustředěný motiv je neukazují nikdy." />
    <Toggle k="snippets" name="Ukázka textu v Klasickém motivu" note="Ostatní motivy ji ukazují vždy." />
    <h3>Otevřená zpráva</h3>
    <Choice k="markRead" name="Označit jako přečtené" list={[[0, 'Hned po otevření'], [2, 'Po 2 sekundách'], [5, 'Po 5 sekundách'], [-1, 'Jen ručně']]} />
    <Choice k="after" name="Po smazání nebo přesunu" list={[['next', 'Otevřít další zprávu'], ['prev', 'Otevřít předchozí zprávu'], ['list', 'Zůstat v seznamu']]} />
    <Choice k="readSize" name="Velikost písma prostých zpráv" note="Zprávy s vlastním vzhledem si velikost určují samy." list={[[12, '12'], [14, '14, podle motivu'], [16, '16'], [18, '18'], [20, '20']]} />
    <Toggle k="plain" name="Zobrazovat jen prostý text" note="Bez barev, obrázků a rozvržení." />
    <Toggle k="chips" name="Rychlé odpovědi pod zprávou" />
    <h3>Obrázky z internetu</h3>
    <Choice k="images" name="Načítat obrázky" note="Odesílatel podle nich pozná, že jsi zprávu otevřel(a). Ve spamu zůstanou skryté vždy." list={[['ask', 'Až na vyžádání'], ['always', 'Vždy']]} />
    {trusted.length > 0 && <><p className="dim">Vždy se zobrazí u těchto odesílatelů:</p>{trusted.map(t => <div className="line" key={t}><span className="grow">{t}</span><button className="icon" aria-label={`Odebrat ${t}`} onClick={() => prefs.set('trusted', trusted.filter(x => x !== t).join('\n'))}><Trash2 size={15} /></button></div>)}</>}
  </>
}
function Writing() {
  const s = useStore()
  return <>
    <h3>Odesílání</h3>
    <Choice k="undoSeconds" name="Možnost vzít odeslání zpět" note="Zpráva chvíli počká a jde ještě zastavit." list={[[0, 'Vypnuto'], [5, '5 sekund'], [10, '10 sekund'], [20, '20 sekund'], [30, '30 sekund']]} />
    <Toggle k="warnSubject" name="Upozornit na chybějící předmět" />
    <Toggle k="warnFiles" name="Upozornit na zapomenutou přílohu" note="Když o příloze píšeš, ale žádná není přidaná." />
    <Toggle k="bccSelf" name="Posílat si skrytou kopii" />
    <h3>Psaní</h3>
    <Toggle k="ownWindow" name="Psát v samostatném okně" note="Okno jde posunout kamkoli a může jich být otevřených víc." />
    <Choice k="defaultAccount" name="Nové zprávy posílat z" note="V otevřené složce účtu se použije ten účet." list={[['', 'První účet'], ...s.data.accounts.map(a => [a.id, a.address] as [string, string])]} />
    <Choice k="font" name="Písmo" list={(Object.keys(FONTS) as (keyof typeof FONTS)[]).map(f => [f, FONTS[f].name])} />
    <Choice k="fontSize" name="Velikost písma" list={[12, 13, 14, 15, 16, 18].map(n => [n, `${n}`])} />
    <Toggle k="quote" name="Citovat původní zprávu v odpovědi" />
    <Toggle k="spell" name="Kontrola pravopisu" note="Jazyky se nastavují v systému." />
  </>
}

function Signatures() {
  const s = useStore(), list = s.data.signatures ?? [], [at, setAt] = useState(list[0]?.id), sign = list.find(x => x.id === at) ?? list[0]
  const put = (p: Partial<typeof list[0]>) => s.change({ signatures: (s.data.signatures ?? []).map(x => x.id === sign!.id ? { ...x, ...p } : x) })
  const add = () => {
    const id = uid(), a = s.data.accounts[0]
    s.change({ signatures: [...list, { id, name: `Podpis ${list.length + 1}`, html: `<div>${cleanHtml(a?.fullName ?? '') || 'Tvoje jméno'}</div><div>${cleanHtml(a?.address ?? '')}</div>` }] }); setAt(id)
    // První podpis se rovnou použije, jinak by to vypadalo, že nefunguje.
    if (!list.length) for (const x of s.data.accounts) s.setSignature(x.id, 'new', id)
  }
  const remove = () => s.set({ ask: { title: `Smazat podpis ${sign!.name}?`, text: 'Účty, které ho používají, zůstanou bez podpisu.', label: 'Smazat', run: () => {
    s.change({ signatures: s.data.signatures!.filter(x => x.id !== sign!.id), options: s.data.options?.filter(o => !(o.id.startsWith('sign:') && o.value === sign!.id)) }) } } })
  return <>
    <div className="signs"><div>{list.map(x => <button key={x.id} className={x.id === sign?.id ? 'on' : ''} aria-current={x.id === sign?.id} onClick={() => setAt(x.id)}>{x.name || 'Bez názvu'}</button>)}<button className="btn small" onClick={add}><Plus size={14} />Nový podpis</button></div>
      {sign ? <div className="edit"><div className="line"><input aria-label="Název podpisu" value={sign.name} onChange={e => put({ name: e.target.value })} /><button className="icon" title="Smazat podpis" aria-label="Smazat podpis" onClick={remove}><Trash2 size={16} /></button></div>
        <div className="signbox"><Editor key={sign.id} m={{ html: sign.html, body: '' }} focus={false} max={0.3} put={p => put({ html: cleanHtml(p.html) })} /></div><p className="dim">Text jde formátovat, vložit odkaz i logo do 300 kB.</p></div>
        : <p className="empty">Zatím tu žádný podpis není.</p>}</div>
    {list.length > 0 && <><h3>Který podpis použít</h3>{s.data.accounts.map(a => <div className="set" key={a.id}><span>{a.name}<small>{a.address}</small></span>
      <select aria-label={`Nové zprávy: ${a.address}`} value={s.signatureId(a.id, 'new')} onChange={e => s.setSignature(a.id, 'new', e.target.value || undefined)}><option value="">Nové: bez podpisu</option>{list.map(x => <option key={x.id} value={x.id}>Nové: {x.name}</option>)}</select>
      <select aria-label={`Odpovědi: ${a.address}`} value={s.replySignatureOwn(a.id) ? s.signatureId(a.id, 'reply') : 'same'} onChange={e => s.setSignature(a.id, 'reply', e.target.value === 'same' ? undefined : e.target.value)}><option value="same">Odpovědi: stejný</option><option value="">Odpovědi: bez podpisu</option>{list.map(x => <option key={x.id} value={x.id}>Odpovědi: {x.name}</option>)}</select></div>)}
      <p className="dim">Podpis jde u každé zprávy změnit i přímo při psaní.</p></>}
  </>
}
function Templates() {
  const s = useStore(), list = s.templates, put = (id: string, p: object) => s.change({ templates: list.map(t => t.id === id ? { ...t, ...p } : t) })
  return <>
    <p className="dim">Šablony najdeš pod otevřenou zprávou, v šipce u tlačítka Odpovědět a při psaní. Můžeš v nich použít <code>{'{jméno}'}</code> (jméno druhé strany), <code>{'{datum}'}</code> a <code>{'{podpis}'}</code>, který doplní rozloučení, jen když účet nemá vlastní podpis.</p>
    {list.map(t => <fieldset key={t.id}><div className="line"><input aria-label="Název šablony" value={t.title} onChange={e => put(t.id, { title: e.target.value })} /><button className="icon" aria-label={`Smazat šablonu ${t.title}`} title="Smazat šablonu" onClick={() => s.change({ templates: list.filter(x => x.id !== t.id) })}><Trash2 size={16} /></button></div>
      <textarea aria-label={`Text šablony ${t.title}`} rows={Math.min(8, Math.max(3, t.text.split('\n').length))} value={t.text} onChange={e => put(t.id, { text: e.target.value })} /></fieldset>)}
    <footer>{s.data.templates && <button className="btn" onClick={() => s.set({ ask: { title: 'Vrátit původní šablony?', text: 'Vlastní šablony se smažou.', label: 'Vrátit', run: () => s.change({ templates: undefined }) } })}>Vrátit původní</button>}<button className="btn primary" onClick={() => s.change({ templates: [...list, { id: uid(), title: 'Nová šablona', text: 'Dobrý den,\n\n\n\n{podpis}' }] })}><Plus size={14} />Přidat šablonu</button></footer>
  </>
}
const gb = (n: number) => `${(n / 1e9).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} GB`
function Model() {
  const s = useStore(), [st, setSt] = useState<AiStatus>(), [error, setError] = useState('')
  const load = () => s.backend?.call<AiStatus>('ai.status').then(setSt, e => setError(String(e.message ?? e)))
  useEffect(() => { void load(); const t = setInterval(load, 1500); return () => clearInterval(t) }, [])
  if (!s.backend) return null
  const pull = (model: string) => { setError(''); s.backend!.call('ai.pull', { model }).then(() => { s.setOpt('aiModel', model); void load() }, e => { setError(String(e.message ?? e)); void load() }) }
  const name = (id: string) => MODELS.find(m => m.id === id)?.name ?? id
  return <>
    <h3>Jazykový model (volitelné)</h3>
    <p className="dim">Všechno výše funguje i bez něj. S modelem jde navíc text překládat, psát podle zadání a volněji přeformulovat. Běží zdarma v tomto počítači a text se nikam neposílá.</p>
    {st && !st.running && <div className="line"><span className="grow">Nejdřív je potřeba bezplatný program Ollama. Po spuštění ho tahle stránka sama najde.</span><a className="btn" href="https://ollama.com/download" target="_blank" rel="noreferrer">Stáhnout Ollamu</a></div>}
    {st?.pull ? <><div className="line"><span className="grow">Stahuji {name(st.pull.model)}{st.pull.total > 0 && `: ${gb(st.pull.done)} z ${gb(st.pull.total)}`}</span><button className="btn" onClick={() => void s.backend!.call('ai.stop', { what: 'pull' })}>Zastavit</button></div><progress max={st.pull.total || undefined} value={st.pull.total ? st.pull.done : undefined} /></>
      : st?.running && <>{st.models.length > 0 && <Row name="Používat"><select value={pickModel(st, s.opt('aiModel'))} onChange={e => s.setOpt('aiModel', e.target.value)}>{st.models.map(m => <option key={m.name} value={m.name}>{name(m.name)} ({gb(m.size)})</option>)}</select></Row>}
        {MODELS.filter(m => !st.models.some(x => x.name === m.id)).map(m => <div className="set" key={m.id}><span>{m.name}<small>{m.note}</small></span><button className="btn" onClick={() => pull(m.id)}><Download size={14} />Stáhnout {m.size}</button></div>)}</>}
    {error && <p className="error">{error}</p>}
  </>
}
function Words() {
  const s = useStore(), [word, setWord] = useState(''), list = s.learned, clean = word.trim()
  return <>
    <p>Tlačítko Úpravy v okně psaní opraví překlepy, háčky, čárky a mezery. Umí i text přeformulovat, prodloužit, zkrátit nebo změnit jeho tón.</p>
    <p className="dim">Pracuje podle českého slovníku a pravidel přímo v aplikaci. Chybu, která sama dává správné slovo, nepozná, třeba „mohly“ místo „mohli“.</p>
    <h3>Vlastní slova</h3>
    <form className="line" onSubmit={e => { e.preventDefault(); s.learn(clean, true); setWord('') }}><input className="grow" aria-label="Nové slovo" placeholder="Jméno, značka, odborný výraz…" value={word} onChange={e => setWord(e.target.value)} /><button className="btn" disabled={!/^\p{L}+$/u.test(clean)}><Plus size={14} />Přidat</button></form>
    {list.map(w => <div className="line" key={w}><span className="grow">{w}</span><button className="icon" aria-label={`Odebrat ${w}`} onClick={() => s.learn(w, false)}><Trash2 size={15} /></button></div>)}
    <Model />
  </>
}
function Notices() {
  const s = useStore()
  return <>
    <Row name="Oznamovat novou poštu, události a úkoly" note="Když zrovna pracuješ v MailPointu, nová pošta se neoznamuje."><input type="checkbox" role="switch" className="switch" checked={prefs.get('notify', 'on') === 'on'} onChange={e => prefs.set('notify', e.target.checked ? 'on' : 'off')} /></Row>
    <Toggle k="notifySubject" name="Ukazovat předmět zprávy" note="Vypni, když na obrazovku vidí i ostatní." />
    <Toggle k="badge" name="Počet nepřečtených na ikoně" />
    <Toggle k="quiet" name="Tichý čas" note="V nastavených hodinách se nic neoznamuje." />
    {s.opt('quiet') && <div className="set"><span>Od – do</span><input type="time" aria-label="Tichý čas od" value={s.opt('quietFrom')} onChange={e => e.target.value && s.setOpt('quietFrom', e.target.value)} /><input type="time" aria-label="Tichý čas do" value={s.opt('quietTo')} onChange={e => e.target.value && s.setOpt('quietTo', e.target.value)} /></div>}
    {s.live && <><h3>Oznamovat účty</h3>{s.data.accounts.map(a => <Row key={a.id} name={a.name} note={a.address}><input type="checkbox" role="switch" className="switch" checked={!s.muted(a.id)} onChange={e => s.setMuted(a.id, !e.target.checked)} /></Row>)}</>}
    {s.backend?.notify && <footer><button className="btn" onClick={() => s.backend!.notify!('MailPoint', 'Takhle bude vypadat oznámení.')}>Vyzkoušet oznámení</button></footer>}
  </>
}
function CalendarPage() {
  const s = useStore()
  return <>
    <Row name="Týden začíná"><select value={s.opt('sunday') ? '1' : ''} onChange={e => s.setOpt('sunday', !!e.target.value)}><option value="">V pondělí</option><option value="1">V neděli</option></select></Row>
    <Choice k="eventMinutes" name="Délka nové události" list={[[15, '15 minut'], [30, '30 minut'], [60, 'Hodina'], [90, 'Hodina a půl'], [120, '2 hodiny']]} />
    <Choice k="eventRemind" name="Upozornění u nové události" list={[[-1, 'Žádné'], [0, 'Při začátku'], [5, '5 minut předem'], [15, '15 minut předem'], [60, 'Hodinu předem'], [1440, 'Den předem']]} />
    <Row name="Barva nové události"><input type="color" value={s.opt('eventColor')} onChange={e => s.setOpt('eventColor', e.target.value)} /></Row>
  </>
}
function KeysPage() {
  const cmd = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+'
  const list: [string, string][] = [[`${cmd}K`, 'Všechny příkazy'], [`${cmd}N`, 'Nová zpráva'], [`${cmd}F`, 'Hledat'], [`${cmd}P`, 'Vytisknout zprávu'], [`${cmd}Z`, 'Vrátit poslední akci'], [`${cmd},`, 'Nastavení'], [`${cmd}Enter`, 'Odeslat rozepsanou zprávu'], [`${cmd}+ / − / 0`, 'Zvětšit, zmenšit, původní velikost'], ['Šipky', 'Pohyb v seznamu'], ['Del', 'Smazat']]
  const letters: [string, string][] = [['N', 'Nová zpráva'], ['R', 'Odpovědět'], ['A', 'Odpovědět všem'], ['F', 'Přeposlat'], ['E', 'Archivovat'], ['M', 'Přesunout do složky'], ['J / K', 'Další a předchozí zpráva'], ['/', 'Hledat']]
  const table = (l: [string, string][]) => <div className="keys">{l.map(([k, t]) => [<kbd key={k}>{k}</kbd>, <span key={`${k}t`}>{t}</span>])}</div>
  return <>{table(list)}<h3>Jednou klávesou</h3><Toggle k="hotkeys" name="Zapnout zkratky na jednu klávesu" note="Vypni, když se ti stává, že něco omylem archivuješ." />{store.opt('hotkeys') && table(letters)}</>
}
function Backup() {
  const s = useStore(), file = useRef<HTMLInputElement>(null)
  const save = async () => {
    const d = new Date(), name = `MailPoint nastavení ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`, text = s.exportSettings()
    if (s.backend?.saveText) return s.backend.saveText(name, text).then(f => s.toast(`Uloženo do Stažených: ${f.name}`, undefined, f.path ? { label: 'Ukázat', run: () => s.backend!.reveal?.(f.path!) } : undefined), e => s.toast(String(e.message ?? e)))
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }
  const load = async (f?: File) => {
    if (!f) return
    const text = await f.text()
    s.set({ ask: { title: 'Načíst zálohu?', text: 'Položky ze zálohy se přidají k současným. Stejné se přepíšou verzí ze zálohy.', label: 'Načíst', run: () => { try { s.importSettings(text); s.toast('Záloha je načtená.') } catch (e) { s.toast(e instanceof Error ? e.message : String(e)) } } } })
  }
  return <>
    <p>Záloha obsahuje podpisy, šablony, pravidla, štítky, kalendář, úkoly a volby z nastavení.</p>
    <p className="dim">Nejsou v ní zprávy, koncepty, hesla, motiv ani barvy. Pošta zůstává na serveru a po přidání účtu se stáhne znovu.</p>
    <footer><button className="btn" onClick={() => file.current?.click()}><Upload size={14} />Načíst zálohu…</button><button className="btn primary" onClick={() => void save()}><Download size={14} />Uložit zálohu</button></footer>
    <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }} />
  </>
}
function About() {
  const s = useStore()
  return <><div className="line"><img src="/icon.svg" alt="" width="64" height="64" /><div><h2>MailPoint</h2><p className="dim">Verze {__VERSION__}</p></div></div>
    {s.live && <p>Účty: {s.data.accounts.length}, stažené zprávy: {s.data.messages.filter(m => m.folder !== 'drafts').length.toLocaleString('cs-CZ')}</p>}
    <p className="dim">Pošta je uložená v tomto počítači a hesla v systémové klíčence. MailPoint se spojuje jen s tvými poštovními servery, případně s přihlášením Microsoftu. Když povolíš obrázky z internetu, stáhnou se ze serverů odesílatele.</p>
    <p className="dim">Český slovník pro Hunspell: Petr Kolář, Miroslav Pošta a další, licence GNU GPL 2.</p></>
}
const BODY: Record<Page, () => ReactNode> = { settings: General, look: LookPage, accounts: Accounts, read: Reading, write: Writing, signatures: Signatures, templates: Templates, words: Words, rules: Rules, labels: Labels, notify: Notices, calendar: CalendarPage, keys: KeysPage, backup: Backup, about: About }

export function Settings({ page }: { page: Page }) {
  const s = useStore(), Body = BODY[page], close = () => s.set({ dialog: undefined }), name = PAGES.find(p => p[0] === page)![1]
  return createPortal(<div className={`overlay${page === 'look' ? ' clear' : ''}`} onMouseDown={e => e.target === e.currentTarget && close()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}>
    <div className="settings" role="dialog" aria-modal="true" aria-label="Nastavení">
      <nav aria-label="Kategorie nastavení"><h2>Nastavení</h2>{PAGES.map(([id, label, Icon, head]) => <div key={id}>{head && <h3>{head}</h3>}<button autoFocus={id === page} className={id === page ? 'on' : ''} aria-current={id === page} onClick={() => s.set({ dialog: id })}><Icon size={15} />{label}</button></div>)}</nav>
      <section className="page"><header><h1>{name}</h1><button className="icon" aria-label="Zavřít nastavení" title="Zavřít" onClick={close}><X size={17} /></button></header><div className="pagebody" key={page}><Body /></div></section>
    </div></div>, document.body)
}
