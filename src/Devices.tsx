import { useEffect, useState } from 'react'
import { MonitorSmartphone, RefreshCw } from 'lucide-react'
import { fmtDateTime } from './core/store'
import { Modal, useStore } from './ui'

const say = (e: unknown) => e instanceof Error ? e.message : String(e)

function Start({ close }: { close: () => void }) {
  const s = useStore(), [account, setAccount] = useState(s.sender()), [found, setFound] = useState<boolean>(), [fresh, setFresh] = useState(false)
  const [password, setPassword] = useState(''), [again, setAgain] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => { let on = true; setFound(undefined); setFresh(false); setError(''); s.lookShare(account).then(x => on && setFound(x), e => on && setError(say(e))); return () => { on = false } }, [account])
  const create = found === false || fresh, short = password.length < 10, differs = create && password !== again
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('')
    try { const joined = await s.startShare(account, password, fresh); s.toast(joined ? 'Hotovo, nastavení z ostatních počítačů je tady.' : 'Synchronizace je zapnutá. Na druhém počítači ji zapni se stejným účtem a heslem.'); close() }
    catch (x) { setError(say(x)) } finally { setBusy(false) }
  }
  return <Modal title="Zapnout synchronizaci" close={close}><form className="form" onSubmit={go}>
    <label>Schránka<select value={account} disabled={busy} onChange={e => setAccount(e.target.value)}>{s.data.accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}</select></label>
    {found === undefined ? !error && <p className="dim">Dívám se do schránky…</p> : <>
      <p>{fresh ? 'Data z ostatních počítačů se ze schránky smažou a nahradí je nastavení z tohoto. Ostatní počítače pak musíš připojit znovu.' : found ? 'V téhle schránce už synchronizace je. Zadej heslo, které jsi zvolil(a) na prvním počítači.' : 'Zvol si nové heslo. Zadáš ho i na dalších počítačích. Nemusí být stejné jako k poště.'}</p>
      <label>Heslo<input type="password" data-focus required minLength={10} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Aspoň 10 znaků" /></label>
      {create && <label>Heslo znovu<input type="password" required autoComplete="new-password" value={again} aria-invalid={!!again && differs} onChange={e => setAgain(e.target.value)} /></label>}
      {create && <p className="dim">Heslo si dobře ulož. Obnovit ho nejde, v tom případě začneš synchronizaci znovu.</p>}
      {found && <p><button type="button" className="link" onClick={() => { setFresh(!fresh); setError('') }}>{fresh ? 'Zpět na připojení' : 'Heslo neznám, začít znovu'}</button></p>}</>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" className="btn" onClick={close}>Zrušit</button><button className={`btn ${fresh ? 'danger' : 'primary'}`} disabled={busy || found === undefined || short || differs}>{busy ? 'Zapínám…' : fresh ? 'Smazat a začít znovu' : found ? 'Připojit' : 'Zapnout'}</button></footer></form></Modal>
}

/** Stejné nastavení na více počítačích přes složku ve vlastní schránce. */
export function Devices() {
  const s = useStore(), share = s.ui.share, [starting, setStarting] = useState(false), [leaving, setLeaving] = useState(false), [busy, setBusy] = useState(false)
  const leave = (wipe: boolean) => { setBusy(true); s.stopShare(wipe).then(() => setLeaving(false), e => s.toast(say(e))).finally(() => setBusy(false)) }
  return <section className="devices">
    <h3><MonitorSmartphone size={16} />Mezi mými počítači</h3>
    <p className="dim">Štítky, pravidla, podpisy, šablony, úkoly, volby, připnuté a odložené zprávy budou všude stejné. Ukládají se zašifrované do složky MailPoint-sync ve tvé schránce, jinam nejdou.</p>
    {share ? <>
      {share.error && <p className="error" role="alert">{share.error}</p>}
      <div className="line"><span className="grow">{s.account(share.account)?.address}<small className="dim"> {share.busy ? 'Srovnávám…' : share.at ? `Naposledy ${fmtDateTime(share.at)}` : ''}</small></span>
        <button className="btn small" disabled={share.busy} onClick={() => void s.syncShare()}><RefreshCw size={13} />Srovnat teď</button><button className="btn small" onClick={() => setLeaving(true)}>Vypnout…</button></div>
    </> : <div className="line"><span className="grow dim">Vypnuto</span><button className="btn" disabled={!s.live} onClick={() => setStarting(true)}>Zapnout…</button></div>}
    <p className="dim">Nepřenášejí se hesla, koncepty, motiv a velikost aplikace. Účty přidáš na každém počítači zvlášť. Události a kontakty z připojených kalendářů si srovnává jejich server.</p>
    {starting && <Start close={() => setStarting(false)} />}
    {leaving && <Modal title="Vypnout synchronizaci?" close={() => setLeaving(false)}><p>Nastavení v tomto počítači zůstane. Když smažeš i data ve schránce, ostatní počítače je tam při příštím srovnání uloží znovu, dokud synchronizaci nevypneš i na nich.</p>
      <footer><button className="btn" onClick={() => setLeaving(false)}>Zrušit</button><button className="btn danger" disabled={busy} onClick={() => leave(true)}>Smazat i ze schránky</button><button className="btn primary" data-focus disabled={busy} onClick={() => leave(false)}>Vypnout tady</button></footer></Modal>}
  </section>
}
