import { useEffect, useState } from 'react'
import { CalendarDays, CheckSquare, Plus, RefreshCw, Users } from 'lucide-react'
import { fmtDateTime } from './core/store'
import type { Remote } from './core/types'
import { Devices } from './Devices'
import { Modal, useStore } from './ui'

interface Source { id: string; name: string; username: string; urls: string[]; account?: string }
const PLACES = {
  seznam: { name: 'Seznam', urls: ['https://caldav.seznam.cz/', 'https://carddav.seznam.cz/'], mail: /@(seznam|email|post|spoluzaci)\.cz$/i, note: 'Když máš u Seznamu dvoufázové ověření, vytvoř si v jeho nastavení heslo aplikace.' },
  icloud: { name: 'iCloud', urls: ['https://caldav.icloud.com/', 'https://contacts.icloud.com/'], mail: /@(icloud|me|mac)\.com$/i, note: 'Apple vyžaduje heslo aplikace. Vytvoříš ho na account.apple.com v části Přihlášení a zabezpečení.' },
  other: { name: 'Jiný server', urls: [] as string[], mail: /^$/, note: 'Nextcloud, Fastmail, Synology a další servery s CalDAV nebo CardDAV. Adresu najdeš v jejich nastavení.' },
}
type Place = keyof typeof PLACES
const say = (e: unknown) => e instanceof Error ? e.message : String(e)

function Add({ close, done }: { close: () => void; done: () => void }) {
  const s = useStore(), fits = (p: Place) => s.data.accounts.find(a => PLACES[p].mail.test(a.address))
  const [place, setPlace] = useState<Place>(() => (['seznam', 'icloud'] as Place[]).find(fits) ?? 'seznam'), mail = fits(place), [own, setOwn] = useState(false)
  const [url, setUrl] = useState(''), [username, setUser] = useState(''), [password, setPass] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const known = !!mail && !own
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const n = await s.addDav({ name: place === 'other' ? url.replace(/^https?:\/\//, '').split('/')[0] : PLACES[place].name, urls: place === 'other' ? [url.trim()] : PLACES[place].urls, username: known ? mail!.address : username.trim(), account: known ? mail!.id : undefined }, known ? undefined : password)
      s.toast(`Připojeno, kalendářů a adresářů: ${n}`); done()
    } catch (x) { setError(say(x)); if (known) setOwn(true) } finally { setBusy(false) }
  }
  return <Modal title="Připojit kalendář a kontakty" close={close}><form className="form" onSubmit={go}>
    <label>Služba<select value={place} onChange={e => { setPlace(e.target.value as Place); setOwn(false); setError('') }}>{(Object.keys(PLACES) as Place[]).map(p => <option key={p} value={p}>{PLACES[p].name}</option>)}</select></label>
    {place === 'other' && <label>Adresa serveru<input required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://cloud.example.cz" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>}
    {known ? <p>Použije se přihlášení účtu <strong>{mail!.address}</strong>. <button type="button" className="link" onClick={() => setOwn(true)}>Zadat jiné</button></p>
      : <><label>Uživatel<input required value={username} onChange={e => setUser(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={place === 'other' ? '' : 'Celá emailová adresa'} /></label>
        <label>Heslo<input required type="password" autoComplete="off" value={password} onChange={e => setPass(e.target.value)} /></label></>}
    <p className="dim">{PLACES[place].note}</p>
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" className="btn" onClick={close}>Zrušit</button><button className="btn primary" disabled={busy}>{busy ? 'Hledám kalendáře…' : 'Připojit'}</button></footer></form></Modal>
}

export function SyncPage() {
  const s = useStore(), [list, setList] = useState<Source[]>(), [adding, setAdding] = useState(false), [leaving, setLeaving] = useState<Source>()
  const load = () => { if (s.live) s.backend!.call<Source[]>('dav.list').then(setList, () => setList([])); else setList([]) }
  useEffect(load, [s.live])
  const remotes = s.data.remotes ?? [], icon = (r: Remote) => r.kind === 'events' ? <CalendarDays size={15} /> : r.kind === 'tasks' ? <CheckSquare size={15} /> : <Users size={15} />
  const loose = (k: Remote['kind']) => (k === 'events' ? s.data.events : k === 'tasks' ? s.data.tasks : s.data.people ?? []).filter(x => !x.cal).length
  const pick = (k: Remote['kind'], label: string, opt: 'newCalendar' | 'newBook' | 'newTasks') => s.places(k).length > 0 && <label className="set"><span>{label}</span><select value={s.home(k) ?? 'local'} onChange={e => s.setOpt(opt, e.target.value)}>{s.places(k).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}<option value="local">Jen v tomto počítači</option></select></label>
  const up = (k: Remote['kind'], what: string) => { const to = s.home(k), n = loose(k), r = remotes.find(x => x.id === to); return r && n > 0 && <div className="set"><span>{what} jen v tomto počítači: {n}<small>Můžeš je přesunout do „{r.name}“.</small></span><button className="btn" onClick={() => s.set({ ask: { title: `Přesunout do „${r.name}“?`, text: `Nahraje se položek: ${n}. Uvidíš je pak i v ostatních zařízeních.`, label: 'Přesunout', run: () => s.upload(k, to!) } })}>Přesunout…</button></div> }
  const leave = (keep: boolean) => { const x = leaving!; setLeaving(undefined); void s.removeDav(x.id, keep).then(load, e => s.toast(say(e))) }
  return <>
    <Devices />
    <h3>Kalendář a kontakty</h3>
    <p className="dim">Kalendář a kontakty budou stejné v MailPointu, v telefonu i na webu služby. Kalendář Googlu a Microsoftu se tu připojit nedá.</p>
    {!s.live && <p className="dim">V ukázce se připojit nejde, nejdřív přidej svůj účet.</p>}
    {list?.map(x => <section className="davs" key={x.id}><div className="line"><h3 className="grow">{x.name}<small className="dim"> {x.username}</small></h3><button className="btn small" onClick={() => setLeaving(x)}>Odpojit…</button></div>
      {remotes.filter(r => r.dav === x.id).map(r => <label className="set" key={r.id}><span className="rname">{icon(r)}<i style={{ background: r.color ?? 'transparent' }} />{r.name}{!r.writable && <small>Jen pro čtení</small>}</span><input type="checkbox" role="switch" className="switch" checked={r.on} onChange={e => s.toggleRemote(r.id, e.target.checked)} /></label>)}</section>)}
    {s.ui.davProblems?.map(p => <p className="error" key={p}>{p}</p>)}
    {!!list?.length && <>{pick('events', 'Nové události ukládat do', 'newCalendar')}{pick('people', 'Nové kontakty ukládat do', 'newBook')}{pick('tasks', 'Nové úkoly ukládat do', 'newTasks')}{up('events', 'Události')}{up('people', 'Kontakty')}{up('tasks', 'Úkoly')}</>}
    <footer>{!!list?.length && <><span className="dim grow">{s.ui.davSyncing ? 'Srovnávám…' : s.ui.davAt ? `Naposledy ${fmtDateTime(s.ui.davAt)}` : ''}</span><button className="btn" disabled={s.ui.davSyncing} onClick={() => void s.syncDav()}><RefreshCw size={14} />Srovnat teď</button></>}
      <button className={`btn${list?.length ? '' : ' primary'}`} disabled={!s.live} onClick={() => setAdding(true)}><Plus size={14} />Připojit</button></footer>
    {adding && <Add close={() => setAdding(false)} done={() => { setAdding(false); load() }} />}
    {leaving && <Modal title={`Odpojit ${leaving.name}?`} close={() => setLeaving(undefined)}><p>Na serveru se nic nesmaže. Co s událostmi, kontakty a úkoly v MailPointu?</p>
      <footer><button className="btn" onClick={() => setLeaving(undefined)}>Zrušit</button><button className="btn danger" onClick={() => leave(false)}>Odebrat</button><button className="btn primary" data-focus onClick={() => leave(true)}>Nechat tady</button></footer></Modal>}
  </>
}
