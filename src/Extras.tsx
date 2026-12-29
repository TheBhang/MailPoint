import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { AWAY, awayNow, awayOver } from './core/extra'
import { fmtDateTime } from './core/store'
import { Row } from './Settings'
import { Modal, toInput, useStore } from './ui'

const say = (e: unknown) => e instanceof Error ? e.message : String(e)
const Switch = ({ on, set, name, note, disabled }: { on: boolean; set: (on: boolean) => void; name: string; note?: string; disabled?: boolean }) =>
  <Row name={name} note={note}><input type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} onChange={e => set(e.target.checked)} /></Row>

function AwayBox() {
  const s = useStore(), a = s.away, date = (t?: number) => t ? toInput(t) : '', at = (v: string) => v ? new Date(v).getTime() : undefined, wrong = !!a.from && !!a.to && a.to <= a.from
  const state = !a.on ? '' : wrong ? 'Konec musí být po začátku.' : awayOver(a) ? 'Doba skončila, už se neodpovídá.' : !awayNow(a) ? `Začne ${fmtDateTime(a.from!)}.` : `Zapnuto. Odpověď už dostalo lidí: ${Object.keys(a.told).length}`
  return <>
    <Switch on={a.on} disabled={!s.live} set={on => s.setAway({ on, ...(on && awayOver({ ...a, on }) && { from: undefined, to: undefined }) })} name="Odpověď v nepřítomnosti" note="Na nové zprávy odpoví za tebe. Počítač i MailPoint musí být zapnuté." />
    {a.on && <div className="extra">
      {state && <p className={wrong ? 'error' : 'dim'} role="status">{state}</p>}
      <div className="line"><label>Od<input type="datetime-local" value={date(a.from)} onChange={e => s.setAway({ from: at(e.target.value) })} /></label><label>Do<input type="datetime-local" value={date(a.to)} onChange={e => s.setAway({ to: at(e.target.value) })} /></label></div>
      <p className="dim">Bez data platí hned a do vypnutí.</p>
      <input aria-label="Předmět odpovědi" placeholder={AWAY.subject} value={a.subject} onChange={e => s.setAway({ subject: e.target.value })} />
      <textarea aria-label="Text odpovědi" rows={6} value={a.text} onChange={e => s.setAway({ text: e.target.value })} />
      <Switch on={a.known} set={known => s.setAway({ known })} name="Jen lidem z mých kontaktů" />
      {s.data.accounts.length > 1 && s.data.accounts.map(x => { const all = s.data.accounts.map(y => y.id), now = a.accounts.length ? a.accounts : all; return <Switch key={x.id} on={now.includes(x.id)} name={x.address} disabled={now.length === 1 && now[0] === x.id} set={on => { const next = on ? [...now, x.id] : now.filter(y => y !== x.id); s.setAway({ accounts: next.length === all.length ? [] : next }) }} /> })}
      <p className="dim">Každý dostane odpověď nejvýš jednou za týden. Newsletterům, robotům a hromadné poště se neodpovídá. Zapni ji jen na jednom počítači, jinak by odpověď přišla dvakrát.</p></div>}
  </>
}

function FilesBox() {
  const s = useStore(), on = s.opt('mailFiles'), input = useRef<HTMLInputElement>(null), [files, setFiles] = useState<File[]>()
  return <>
    <Switch on={on} set={x => s.setOpt('mailFiles', x)} name="Import a export zpráv" note="Soubory .eml a .mbox, třeba z eM Clientu nebo Thunderbirdu." />
    {on && <div className="extra"><p className="dim">Zprávu uložíš pravým tlačítkem v seznamu, volbou Uložit jako soubor .eml. Jde vybrat i víc zpráv najednou.</p>
      <footer><button className="btn" disabled={!s.live} onClick={() => input.current?.click()}><Upload size={14} />Importovat zprávy…</button></footer>
      <input ref={input} type="file" multiple accept=".eml,.mbox,.mbx,message/rfc822" hidden onChange={e => { const l = [...e.target.files ?? []]; e.target.value = ''; if (l.length) setFiles(l) }} />
      {files && <Import files={files} close={() => setFiles(undefined)} />}</div>}
  </>
}
function Import({ files, close }: { files: File[]; close: () => void }) {
  const s = useStore(), [account, setAccount] = useState(s.data.accounts[0].id), folders = (s.data.folders ?? []).filter(f => f.accountId === account && f.key !== 'drafts')
  const [chosen, setFolder] = useState(''), folder = folders.some(f => f.key === chosen) ? chosen : folders.find(f => f.key === 'archive')?.key ?? folders[0]?.key ?? ''
  const [step, setStep] = useState<{ done: number; all: number }>(), [end, setEnd] = useState<string>(), [error, setError] = useState('')
  const go = async () => {
    setStep({ done: 0, all: 0 }); setError('')
    try {
      const data: { data: Uint8Array }[] = []
      for (const f of files) data.push({ data: new Uint8Array(await f.arrayBuffer()) })
      const r = await s.importMail(data, account, folder, (done, all) => setStep({ done, all }))
      setEnd([`Nahráno zpráv: ${r.added}.`, r.same && `Už ve složce byly: ${r.same}.`, r.bad && `Nejde přečíst: ${r.bad}.`].filter(Boolean).join(' '))
    } catch (e) { setError(`${say(e)}. Co se už nahrálo, zůstane. Při dalším pokusu se to přeskočí.`) } finally { setStep(undefined) }
  }
  return <Modal title="Importovat zprávy" close={() => !step && close()}>
    {end ? <><p role="status">{end}</p><footer><button className="btn primary" data-focus onClick={close}>Hotovo</button></footer></>
      : <><p>Vybrané soubory: {files.length}. Zprávy se nahrají do tvé schránky na serveru, takže je uvidíš i v ostatních zařízeních.</p>
        <label>Účet<select value={account} disabled={!!step} onChange={e => setAccount(e.target.value)}>{s.data.accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}</select></label>
        <label>Složka<select value={folder} disabled={!!step} onChange={e => setFolder(e.target.value)}>{folders.map(f => <option key={f.key} value={f.key}>{s.folderTitle(account, f.key)}</option>)}</select></label>
        {step && <p role="status">{step.all ? `Nahrávám ${step.done} z ${step.all}…` : 'Čtu soubory…'}</p>}{error && <p className="error" role="alert">{error}</p>}
        <footer><button className="btn" disabled={!!step} onClick={close}>Zrušit</button><button className="btn primary" disabled={!!step || !folder} onClick={() => void go()}>Nahrát</button></footer></>}
  </Modal>
}

function TasksBox() {
  const s = useStore(), [busy, setBusy] = useState(false), on = s.opt('davTasks'), n = (s.data.remotes ?? []).filter(r => r.kind === 'tasks').length
  const turn = (x: boolean) => { setBusy(true); s.setDavTasks(x).catch(e => s.toast(say(e))).finally(() => setBusy(false)) }
  return <>
    <Switch on={on} disabled={busy || !s.live} set={turn} name="Úkoly na serveru" note="Stejné úkoly v MailPointu, v telefonu a na webu služby." />
    {on && <div className="extra"><p className="dim">{n ? `Připojené seznamy úkolů: ${n}. Jednotlivě se vypínají na stránce Synchronizace.` : 'Žádný připojený server zatím úkoly nenabízí. Umí je třeba Nextcloud, Fastmail nebo Synology. Připomínky z iPhonu Apple jiným aplikacím nezpřístupňuje.'}</p>
      <footer><button className="btn" onClick={() => s.set({ dialog: 'sync' })}>Otevřít Synchronizaci</button></footer></div>}
  </>
}

export const Extras = () => <><p className="dim">Všechno na téhle stránce je dobrovolné. Dokud to nezapneš, MailPoint se chová jako dřív.</p><AwayBox /><FilesBox /><TasksBox /></>
