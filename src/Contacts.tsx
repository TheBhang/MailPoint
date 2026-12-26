import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, Mail, MoreHorizontal, Pencil, Plus, Search, Trash2, Upload, UserPlus, Users } from 'lucide-react'
import { bare, decodeText, parseContacts, toVcf } from './core/contacts'
import { fold } from './core/store'
import type { Person } from './core/types'
import { Avatar, download, Menu, Modal, useStore } from './ui'

/** Kreslí se nejvýš tolik řádků, zbytek najde hledání. */
const MANY = 400
export function Contacts() {
  const s = useStore(), [q, setQ] = useState(''), [picked, setPicked] = useState<string>(), [mail, setMail] = useState(false), [group, setGroup] = useState(''), file = useRef<HTMLInputElement>(null)
  useEffect(() => { s.loadContacts() }, [])
  const people = s.data.people ?? [], words = fold(q).split(/\s+/).filter(Boolean), hit = (...x: (string | undefined)[]) => { const t = fold(x.join(' ')); return words.every(w => t.includes(w)) }
  const list = useMemo(() => people.filter(p => (!group || p.groups?.includes(group)) && hit(p.name, ...p.emails, p.phone, p.company, ...p.groups ?? [])).sort((a, b) => a.name.localeCompare(b.name, 'cs')), [people, q, group])
  const others = mail ? s.contacts.filter(c => !s.person(c.address) && hit(c.name, c.address)) : []
  const p = mail ? undefined : people.find(x => x.id === picked)
  const load = async (f?: File) => {
    if (!f) return
    const add = parseContacts(decodeText(await f.arrayBuffer()))
    if (!add.length) return s.toast('V souboru nejsou žádné kontakty. Umím .vcf a .csv.')
    const r = s.importPeople(add)
    setMail(false); setQ('')
    s.toast(`Přidáno kontaktů: ${r.created}${r.updated ? `, doplněno: ${r.updated}` : ''}${r.created + r.updated ? '' : '. Všechny už tu jsou'}`)
  }
  const write = (to: string) => { s.set({ section: 'mail' }); s.newDraft({ to }) }
  const n = mail ? others.length : list.length
  return <section className={`page contacts${p ? ' detail' : ''}`}>
    <header><h1>Kontakty</h1>
      <div className="views" role="group" aria-label="Které kontakty">{[['Uložené', false], ['Z pošty', true]].map(([t, v]) => <button key={String(t)} aria-pressed={mail === v} className={mail === v ? 'on' : ''} onClick={() => setMail(!!v)}>{t}</button>)}</div>
      <Menu title="Import a export" className="icon" items={[{ label: 'Importovat kontakty…', icon: <Upload size={14} />, run: () => file.current?.click() }, { label: 'Exportovat všechny (.vcf)', icon: <Download size={14} />, disabled: !people.length, run: () => download('MailPoint kontakty.vcf', toVcf(people), 'text/vcard') }]}><MoreHorizontal size={18} /></Menu>
      <input ref={file} type="file" data-contacts accept=".vcf,.csv,text/vcard,text/csv" hidden onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }} />
      <button className="btn primary" onClick={() => s.editPerson()}><Plus size={14} />Kontakt</button></header>
    <div className="people">
      <div className="plist"><div className="search"><Search size={14} /><input aria-label="Hledat kontakt" placeholder={mail ? 'Hledat adresu' : 'Hledat kontakt'} value={q} onChange={e => setQ(e.target.value)} /></div>
        {!mail && s.groups.length > 0 && <div className="line pgroup"><select aria-label="Skupina" value={group} onChange={e => setGroup(e.target.value)}><option value="">Všechny skupiny</option>{s.groups.map(g => <option key={g}>{g}</option>)}</select>{group && s.members(group).length > 0 && <button className="btn small" onClick={() => write(s.members(group).join(', '))}><Mail size={14} />Napsat všem</button>}</div>}
        <div className="prows">
          {mail ? others.slice(0, MANY).map(c => <div key={c.address} className="prow"><Avatar name={c.name || c.address} /><button className="pname" title={`Napsat na ${c.address}`} onClick={() => write(c.address)}><strong>{c.name || c.address}</strong>{c.name && <span className="dim">{c.address}</span>}</button>
            <button className="icon" title="Uložit do kontaktů" aria-label={`Uložit ${c.address} do kontaktů`} onClick={() => s.editPerson({ name: c.name || '', emails: [c.address] })}><UserPlus size={16} /></button></div>)
            : list.slice(0, MANY).map(x => <button key={x.id} className={`prow${x.id === picked ? ' on' : ''}`} aria-pressed={x.id === picked} onClick={() => setPicked(x.id)} onDoubleClick={() => x.emails[0] && write(x.emails[0])}><Avatar name={x.name} /><span className="pname"><strong>{x.name}</strong><span className="dim">{x.company || x.emails[0] || x.phone}</span></span></button>)}
          {n > MANY && <p className="empty">Zobrazeno prvních {MANY} z {n}. Zbytek najdeš hledáním.</p>}
          {!n && (q ? <p className="empty">Nic neodpovídá hledání.</p> : mail ? <p className="empty">Adresy se objeví, až se stáhne pošta.</p> : null)}
        </div></div>
      <div className="pcard">{p ? <Card p={p} write={write} back={() => setPicked(undefined)} />
        : !people.length && !mail ? <div className="none"><Users size={42} strokeWidth={1} /><h2>Zatím tu nejsou žádné kontakty</h2><p className="dim">V eM Clientu, Googlu nebo Outlooku kontakty vyexportuj do souboru .vcf nebo .csv a načti ho tady. Jednotlivé lidi uložíš i ze seznamu Z pošty.</p><button className="btn primary" onClick={() => file.current?.click()}><Upload size={14} />Importovat kontakty</button></div>
          : <div className="none"><Users size={42} strokeWidth={1} /><p className="dim">{mail ? 'Lidé, se kterými si píšeš. Kliknutím začneš novou zprávu.' : 'Vyber kontakt ze seznamu.'}</p></div>}</div>
    </div></section>
}
function Card({ p, write, back }: { p: Person; write: (to: string) => void; back: () => void }) {
  const s = useStore()
  return <><button className="btn small pback" onClick={back}><ArrowLeft size={14} />Zpět</button>
    <div className="phead"><Avatar name={p.name} size={56} /><div><h2>{p.name}</h2>{p.company && <p className="dim">{p.company}</p>}</div></div>
    <div className="line">{p.emails[0] && <button className="btn primary" onClick={() => write(p.emails[0])}><Mail size={14} />Napsat</button>}
      {p.emails[0] && <button className="btn" onClick={() => s.set({ section: 'mail', view: 'all', everywhere: true, filter: 'all', selection: [], search: `od:${p.emails[0]}` })}><Search size={14} />Zprávy</button>}
      {!s.readOnly(p) && <><button className="btn" onClick={() => s.editPerson(p)}><Pencil size={14} />Upravit</button>
      <button className="btn danger" onClick={() => s.set({ ask: { title: 'Smazat kontakt?', text: `${p.name} zmizí z kontaktů${p.cal ? ' i na serveru a v ostatních zařízeních' : ''}. Zprávy zůstanou.`, label: 'Smazat', run: () => { s.removePerson(p.id); back() } } })}><Trash2 size={14} />Smazat</button></>}</div>
    <dl>{p.emails.length > 0 && <><dt>Email</dt><dd>{p.emails.map(e => <button key={e} className="more" onClick={() => write(e)}>{e}</button>)}</dd></>}
      {p.phone && <><dt>Telefon</dt><dd>{p.phone}</dd></>}{!!p.groups?.length && <><dt>Skupiny</dt><dd>{p.groups.join(', ')}</dd></>}{p.cal && s.data.remotes?.some(r => r.id === p.cal) && <><dt>Uloženo v</dt><dd>{s.data.remotes.find(r => r.id === p.cal)!.name}</dd></>}{p.note && <><dt>Poznámka</dt><dd>{p.note}</dd></>}</dl></>
}

export function PersonDialog({ person }: { person: Person }) {
  const s = useStore(), [p, set] = useState(person), [mails, setMails] = useState(person.emails.join(', ')), [groups, setGroups] = useState((person.groups ?? []).join(', ')), books = s.places('people')
  const emails = [...new Set(mails.split(/[,;\s]+/).map(bare).filter(Boolean))], bad = emails.some(e => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e)), taken = emails.map(e => s.person(e)).find(x => x && x.id !== p.id)
  const close = () => s.set({ person: undefined }), ok = !bad && !taken && (!!p.name.trim() || emails.length > 0)
  return <Modal title={s.data.people?.some(x => x.id === p.id) ? 'Upravit kontakt' : 'Nový kontakt'} close={close}>
    <label>Jméno<input value={p.name} onChange={e => set({ ...p, name: e.target.value })} /></label>
    <label>Email<input value={mails} inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="Více adres odděl čárkou" aria-invalid={bad} onChange={e => setMails(e.target.value)} /></label>
    {bad && <p className="error">Některá adresa není platná.</p>}{taken && <p className="error">Tuhle adresu už má {taken.name}.</p>}
    <label>Telefon<input value={p.phone ?? ''} onChange={e => set({ ...p, phone: e.target.value })} /></label>
    <label>Firma<input value={p.company ?? ''} onChange={e => set({ ...p, company: e.target.value })} /></label>
    <label>Skupiny<input value={groups} list="groups" placeholder="Rodina, Práce" onChange={e => setGroups(e.target.value)} /></label><datalist id="groups">{s.groups.map(g => <option key={g} value={g} />)}</datalist>
    {(books.length > 0 || p.cal) && <label>Uložit do<select value={p.cal ?? ''} onChange={e => set({ ...p, cal: e.target.value || undefined })}>{books.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}<option value="">Jen tento počítač</option></select></label>}
    <label>Poznámka<textarea rows={3} value={p.note ?? ''} onChange={e => set({ ...p, note: e.target.value })} /></label>
    <footer><button className="btn" onClick={close}>Zrušit</button><button className="btn primary" disabled={!ok} onClick={() => s.savePerson({ ...p, name: p.name.trim() || emails[0], emails, groups: (g => g.length ? g : undefined)([...new Set(groups.split(/[,;]/).map(x => x.trim()).filter(Boolean))]) })}>Uložit</button></footer>
  </Modal>
}
