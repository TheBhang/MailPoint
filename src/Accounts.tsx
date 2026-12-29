import { useEffect, useRef, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { webBackend } from './core/backend'
import type { Account } from './core/types'
import { Modal, useStore } from './ui'

const say = (e: unknown) => e instanceof Error ? e.message : String(e)
const COLORS = ['#e2604f', '#4c8df6', '#3fae6a', '#9b6bf2', '#f2b632', '#2bb3a3', '#e5679a']
/** ID aplikace MailPoint registrované u Microsoftu. Když je vyplněné, nikdo další nic neregistruje a jen se přihlásí. */
export const OUTLOOK_APP = ''
const microsoft = (x?: Found) => x?.auth === 'microsoft' || /(^|\.)outlook\.office365\.com$/i.test(x?.imapHost ?? '')
interface Found { imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; note: string; auth?: 'password' | 'microsoft' }

const HELP: Record<string, { url: string; label: string }> = {
  'imap.gmail.com': { url: 'https://myaccount.google.com/apppasswords', label: 'Vytvořit heslo aplikace u Googlu' },
  'imap.mail.me.com': { url: 'https://account.apple.com/account/manage', label: 'Vytvořit heslo aplikace u Applu' },
}
/** Google heslo aplikace ukazuje po čtveřicích s mezerami, které do něj nepatří. */
const tidy = (p: string) => /^([a-z]{4}\s){3}[a-z]{4}$/i.test(p.trim()) ? p.replace(/\s/g, '') : p

function AddAccount({ done }: { done: () => void }) {
  const s = useStore()
  const [f, set] = useState({ fullName: '', address: '', password: '', name: '', username: '' })
  const [client, setClient] = useState(OUTLOOK_APP || (s.live && s.data.accounts.find(a => a.clientId)?.clientId) || ''), [code, setCode] = useState<{ userCode: string; url: string }>(), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [servers, setServers] = useState<Found>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const discover = async () => {
    if (servers || !/@[^\s@]+\.[^\s@]+$/.test(f.address.trim())) return servers
    try { const x = await s.backend!.call<Found>('accounts.discover', { address: f.address.trim() }); setServers(x); return x } catch (e) { setError(say(e)) }
  }
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    const found = await discover()
    if (!found) return setError('Zkontroluj emailovou adresu.')
    if (microsoft(found) && !client.trim()) return
    setBusy(true); setError('')
    const { note: _, auth: __, ...hosts } = found
    try {
      const account = { ...hosts, fullName: f.fullName.trim(), address: f.address.trim(), username: f.username.trim() || f.address.trim(), name: (f.name.trim() || f.address.split('@')[1].split('.')[0]).toUpperCase(), color: COLORS[(s.live ? s.data.accounts.length : 0) % COLORS.length] }
      if (!microsoft(found)) await s.addAccount(account, tidy(f.password))
      else {
        const c = await s.backend!.call<{ userCode: string; url: string; deviceCode: string; interval: number }>('oauth.start', { clientId: client.trim() })
        setCode(c)
        for (;;) {
          await new Promise(r => setTimeout(r, c.interval * 1000))
          if (!alive.current) return
          const r = await s.backend!.call<{ pending?: boolean }>('oauth.finish', { clientId: client.trim(), deviceCode: c.deviceCode, account })
          if (!r.pending) break
        }
        await s.connect(s.backend!)
      }
      done()
    } catch (x) { setError(say(x)); setCode(undefined) } finally { setBusy(false) }
  }
  const put = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => set({ ...f, [k]: e.target.value })
  const help = servers && HELP[servers.imapHost]
  return <form onSubmit={add} className="form">
    <label>Tvoje jméno<input required value={f.fullName} onChange={put('fullName')} autoComplete="name" /></label>
    <label>Email<input required type="email" value={f.address} onChange={e => { put('address')(e); setServers(undefined) }} onBlur={() => void discover()} autoCapitalize="off" /></label>
    {microsoft(servers) ? OUTLOOK_APP ? <p className="dim">Heslo zadáš jen na stránce Microsoftu, MailPoint ho neuvidí.</p> : <>
      <p className="dim">Microsoft pouští jen zaregistrované aplikace. Stačí jedna registrace pro všechny tvoje účty. Dělá se ve firemním nebo vlastním adresáři Microsoft Entra, samotný osobní účet na ni nejspíš stačit nebude.</p>
      <details open={!client}><summary>Jak získat ID aplikace</summary><ol className="steps">
        <li>Otevři <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade" target="_blank" rel="noreferrer">registraci aplikace</a> a přihlas se účtem Microsoft.</li>
        <li>Do názvu napiš MailPoint. U typu účtů vyber možnost, která zahrnuje účty všech organizací i osobní účty Microsoft (personal Microsoft accounts).</li>
        <li>Klikni na Register, potom v Authentication zapni „Allow public client flows“ a ulož.</li>
        <li>V přehledu zkopíruj „Application (client) ID“ a vlož ho sem.</li></ol></details>
      <label>ID aplikace<input required pattern="\s*[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\s*" title="ID má tvar 00000000-0000-0000-0000-000000000000" value={client} onChange={e => setClient(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" autoCapitalize="off" /></label></>
      : <label>{help ? 'Heslo aplikace' : 'Heslo'}<input required type="password" value={f.password} onChange={put('password')} autoComplete="off" /></label>}
    {code && <p role="status">Otevři <a href={code.url} target="_blank" rel="noreferrer">{code.url}</a> a zadej kód <strong className="code">{code.userCode}</strong> <button type="button" className="btn small" onClick={() => void navigator.clipboard?.writeText(code.userCode).then(() => s.toast('Zkopírováno'), () => {})}>Kopírovat</button> Tady to pak samo doběhne.</p>}
    {servers && <><p className="dim">{servers.note}{help && <> <a href={help.url} target="_blank" rel="noreferrer">{help.label}</a></>}</p><details><summary>Název účtu a servery</summary><div className="form">
      <label>Název<input value={f.name} onChange={put('name')} placeholder="Podle domény" /></label>
      <label>Uživatel<input value={f.username} onChange={put('username')} placeholder={f.address} autoCapitalize="off" /></label>
      <label>IMAP<span className="line"><input value={servers.imapHost} onChange={e => setServers({ ...servers, imapHost: e.target.value })} /><input className="port" type="number" aria-label="Port IMAP" value={servers.imapPort} onChange={e => setServers({ ...servers, imapPort: +e.target.value })} /></span></label>
      <label>SMTP<span className="line"><input value={servers.smtpHost} onChange={e => setServers({ ...servers, smtpHost: e.target.value })} /><input className="port" type="number" aria-label="Port SMTP" value={servers.smtpPort} onChange={e => setServers({ ...servers, smtpPort: +e.target.value })} /></span></label>
    </div></details></>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button className="btn primary" disabled={busy}>{code ? 'Čekám na přihlášení…' : busy ? 'Ověřuji přihlášení…' : microsoft(servers) ? 'Přihlásit u Microsoftu' : 'Přidat účet'}</button></footer></form>
}

/** První spuštění: žádná ukázka, rovnou vlastní pošta. */
export function Welcome() {
  const s = useStore()
  return <main className="login" data-tauri-drag-region><div className="modal welcome">
    <img className="logo" src="/logo.svg" alt="" width="56" height="56" /><h1>Přidej svůj email</h1>
    <p className="dim">Heslo zůstane jen v tomto počítači. Pošta na serveru se přidáním účtu nezmění.</p>
    {s.ui.problems.map(p => <p className="error" key={p}>{p}</p>)}
    <AddAccount done={() => {}} />
    <button className="tour" onClick={() => s.openTour()}>Prohlédnout si MailPoint s ukázkovou poštou</button>
  </div></main>
}

export function Accounts() {
  const s = useStore()
  const [adding, setAdding] = useState(!s.live), [removing, setRemoving] = useState<string>(), [editing, setEditing] = useState<string>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  if (!s.backend) return <p>Skutečné účty jde přidat v aplikaci MailPoint. Tady běží jen ukázka.</p>
  return <>
    {s.ui.problems.map(p => <p className="error" key={p}>{p}</p>)}
    {s.live && s.data.accounts.map(a => editing === a.id ? <EditAccount key={a.id} account={a} done={() => setEditing(undefined)} /> : <div className="line" key={a.id}><span className="dot" style={{ background: a.color }} /><span className="grow"><strong>{a.name}</strong><br /><span className="dim">{a.address}</span></span>
      {removing === a.id ? <button className="btn danger" disabled={busy} onClick={async () => { setBusy(true); try { await s.removeAccount(a.id) } catch (e) { setError(say(e)) } setBusy(false); setRemoving(undefined) }}>Opravdu odebrat</button>
        : <><button className="icon" title="Upravit účet" aria-label={`Upravit účet ${a.address}`} onClick={() => setEditing(a.id)}><Pencil size={15} /></button><button className="icon" title="Odebrat účet" aria-label={`Odebrat účet ${a.address}`} onClick={() => setRemoving(a.id)}><Trash2 size={16} /></button></>}</div>)}
    {removing && <p className="dim">Účet se odebere jen z MailPointu. Pošta na serveru zůstane.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {adding ? <AddAccount done={() => setAdding(false)} /> : <footer><button className="btn primary" onClick={() => setAdding(true)}>Přidat účet</button></footer>}
  </>
}

export function Login() {
  const s = useStore(), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  return <main className="login"><form className="modal" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError('')
    try { await webBackend.login(password); await s.connect(webBackend) } catch (x) { setError(say(x)); setBusy(false) }
  }}><img className="logo" src="/logo.svg" alt="" width="64" height="64" /><h1>MailPoint</h1>
    <label>Heslo<input type="password" autoFocus required value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>
    {error && <p className="error" role="alert">{error}</p>}<footer><button className="btn primary" disabled={busy}>Přihlásit</button></footer></form></main>
}

/** Účet tu je, jen k němu chybí heslo. */
export function Unlock({ account }: { account: Account }) {
  const s = useStore(), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const later = () => s.set({ later: [...s.ui.later ?? [], account.id] })
  return <Modal title={`Přihlas se k ${account.address}`} close={later}>
    {account.clientId ? <><p>V nastavení účtů zvol Přidat účet a přihlas se stejnou adresou. Pošta i nastavení zůstanou.</p>
      <footer><button className="btn" onClick={later}>Později</button><button className="btn primary" data-focus onClick={() => { later(); s.set({ dialog: 'accounts' }) }}>Otevřít účty</button></footer></>
      : <form className="form" onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await s.unlock(account.id, tidy(password)) } catch (x) { setError(say(x)); setBusy(false) } }}>
        <p>Zadej heslo k tomuto emailu. MailPoint si ho uloží a dál se ptát nebude.</p>
        <label>Heslo<input type="password" data-focus autoFocus required value={password} onChange={e => setPassword(e.target.value)} autoComplete="off" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <footer><button type="button" className="btn" onClick={later}>Později</button><button className="btn primary" disabled={busy}>{busy ? 'Ověřuji heslo…' : 'Přihlásit'}</button></footer></form>}
  </Modal>
}
function EditAccount({ account, done }: { account: Account; done: () => void }) {
  const s = useStore(), [a, set] = useState(account), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  return <form className="form box" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      if (password) await s.unlock(a.id, tidy(password))
      await s.updateAccount(a.id, { name: a.name.trim() || account.name, fullName: a.fullName?.trim(), color: a.color })
      done()
    } catch (x) { setError(say(x)); setBusy(false) }
  }}><strong>{a.address}</strong>
    <label>Název<span className="line"><input value={a.name} onChange={e => set({ ...a, name: e.target.value })} /><input type="color" aria-label="Barva účtu" value={a.color} onChange={e => set({ ...a, color: e.target.value })} /></span></label>
    <label>Tvoje jméno<input value={a.fullName ?? ''} onChange={e => set({ ...a, fullName: e.target.value })} /></label>
    <div className="line"><button type="button" className="btn small" onClick={() => s.set({ dialog: 'signatures' })}>Podpisy účtu…</button></div>
    {!a.clientId && <label>Nové heslo<input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Jen když se změnilo" autoComplete="off" /></label>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button type="button" className="btn" onClick={done}>Zrušit</button><button className="btn primary" disabled={busy}>{busy && password ? 'Ověřuji heslo…' : 'Uložit'}</button></footer></form>
}
