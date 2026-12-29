import { useEffect, useRef, useState } from 'react'
import { Bold, CalendarClock, ChevronDown, Eraser, FileText, Signature, Image, Italic, Link, List, ListOrdered, Minus, Paperclip, Send, Strikethrough, Trash2, Underline, X, Lock, ShieldCheck } from 'lucide-react'
import { fmtDateTime, fold, recipientsOk, splitList, validRecipients } from './core/store'
import { textToHtml } from './core/html'
import type { Message } from './core/types'
import { EditMenu, EditPanel, type EditorApi, type Job } from './Edits'
import { FONTS } from './core/options'
import { HtmlMail } from './Mail'
import { cleanHtml, laterTimes, Menu, Modal, toInput, useStore, WAIT } from './ui'

const LIMIT = 20 * 1048576
const read = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f) })

export function AddressInput({ label, value, put, invalid, focus }: { label: string; value: string; put: (v: string) => void; invalid: boolean; focus?: boolean }) {
  const s = useStore(), [open, setOpen] = useState(false), [at, setAt] = useState(0)
  const parts = value.split(/[,;]/), q = fold(parts[parts.length - 1].trim()), used = splitList(value).slice(0, -1).map(x => x.toLowerCase())
  const list = open && q.length > 0 ? s.book.filter(c => !used.includes(c.address) && fold(`${c.name} ${c.address}`).split(/[\s@.]+/).concat(c.address).some(w => w.startsWith(q)) && c.address !== q).slice(0, 6) : []
  const teams = open && q.length > 0 ? s.groups.filter(g => fold(g).startsWith(q)).map(g => ({ g, all: s.members(g).filter(a => !used.includes(a)) })).filter(x => x.all.length).slice(0, 3) : []
  const options = [...teams.map(t => ({ key: `g:${t.g}`, name: t.g, note: `skupina, lidí: ${t.all.length}`, value: t.all.join(', ') })), ...list.map(c => ({ key: c.address, name: c.name || c.address, note: c.name && c.address, value: c.address }))].slice(0, 6)
  const pick = (a: string) => { put([...parts.slice(0, -1).map(x => x.trim()), a].join(', ') + ', '); setAt(0) }
  return <label className="address">{label}<input autoFocus={focus} type="text" inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} aria-invalid={invalid} role="combobox" aria-expanded={options.length > 0}
    onChange={e => { put(e.target.value); setOpen(true); setAt(0) }} onBlur={() => { setOpen(false); if (/[,;]\s*$/.test(value)) put(value.replace(/[,;\s]+$/, '')) }}
    onKeyDown={e => {
      if (!options.length) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length) }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(options[at].value) }
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) }
    }} />
    {options.length > 0 && <span className="suggest" role="listbox">{options.map((c, i) => <button type="button" key={c.key} role="option" aria-selected={i === at} className={i === at ? 'on' : ''} onMouseDown={e => { e.preventDefault(); pick(c.value) }}><strong>{c.name}</strong> {c.note}</button>)}</span>}</label>
}

/** Text spravuje prohlížeč; Reactu se jen hlásí změny. */
export function Editor({ m, focus, put, max = 5, api }: { api?: React.RefObject<EditorApi | null>; m: Pick<Message, 'html' | 'body'>; focus: boolean; put: (p: { html: string; body: string }) => void; max?: number }) {
  const s = useStore(), box = useRef<HTMLDivElement>(null), last = useRef<string>(undefined), [link, setLink] = useState<{ range: Range; url: string }>()
  useEffect(() => {
    if (m.html === last.current) return
    box.current!.innerHTML = cleanHtml(m.html ?? textToHtml(m.body))
    if (last.current === undefined && focus) { box.current!.focus(); getSelection()?.collapse(box.current!, 0) }
    last.current = m.html
  }, [m.html])
  const save = () => { const b = box.current!; last.current = b.innerHTML; put({ html: b.innerHTML, body: b.innerText.replace(/\u00a0/g, ' ') }) }
  // Tlačítka mimo text berou zaměření, proto se poslední výběr pamatuje.
  useEffect(() => {
    if (!api) return
    api.current = { box: box.current!, save }
    const f = () => { const x = getSelection(); if (x?.rangeCount && box.current?.contains(x.anchorNode) && api.current) api.current.range = x.getRangeAt(0).cloneRange() }
    document.addEventListener('selectionchange', f); return () => { document.removeEventListener('selectionchange', f); api.current = null }
  }, [])
  const run = (cmd: string, value?: string) => { box.current!.focus(); document.execCommand('styleWithCSS', false, 'true'); document.execCommand(cmd, false, value); save() }
  const images = async (files: File[]) => {
    for (const f of files) {
      if (f.size > max * 1048576) { s.toast(`Obrázek tady může mít nejvýš ${max < 1 ? `${Math.round(max * 1000)} kB` : `${max} MB`}.`); continue }
      const uri = await read(f).catch(() => '')
      if (/^data:image\/(png|jpeg|gif|webp);base64,/.test(uri)) run('insertHTML', `<img src="${uri}" style="max-width:100%">`)
    }
  }
  const paste = (e: React.ClipboardEvent) => {
    const pics = [...e.clipboardData.files].filter(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type)), html = e.clipboardData.getData('text/html')
    e.preventDefault()
    if (pics.length && !html) return void images(pics)
    run('insertHTML', html ? cleanHtml(html).replace(/<style[\s\S]*?<\/style>/gi, '') : textToHtml(e.clipboardData.getData('text/plain')).replace(/^<div>([\s\S]*)<\/div>$/, (all, x) => x.includes('<div>') ? all : x))
  }
  const picker = useRef<HTMLInputElement>(null)
  const tool = (label: string, icon: React.ReactNode, f: () => void) => <button type="button" className="icon" title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={f}>{icon}</button>
  return <>
    <div className="format" role="toolbar" aria-label="Formátování">
      {tool('Tučně', <Bold size={18} />, () => run('bold'))}{tool('Kurzíva', <Italic size={18} />, () => run('italic'))}{tool('Podtržení', <Underline size={18} />, () => run('underline'))}{tool('Přeškrtnutí', <Strikethrough size={18} />, () => run('strikeThrough'))}
      {tool('Odrážky', <List size={18} />, () => run('insertUnorderedList'))}{tool('Číslování', <ListOrdered size={18} />, () => run('insertOrderedList'))}
      {tool('Odkaz', <Link size={18} />, () => { const x = getSelection(); if (x?.rangeCount && box.current!.contains(x.anchorNode)) setLink({ range: x.getRangeAt(0).cloneRange(), url: 'https://' }) })}
      {tool('Obrázek do textu', <Image size={18} />, () => picker.current?.click())}
      <Menu title="Barva textu" className="icon" items={[['Červená', '#c4302b'], ['Modrá', '#2563c9'], ['Zelená', '#23813f'], ['Oranžová', '#b8641b']].map(([label, c]) => ({ label, icon: <span className="dot" style={{ background: c }} />, run: () => run('foreColor', c) }))}><span className="ink">A</span></Menu>
      {tool('Odstranit formátování', <Eraser size={18} />, () => run('removeFormat'))}
      <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={e => { void images([...e.target.files ?? []]); e.target.value = '' }} />
    </div>
    {link && <form className="linkbar" onSubmit={e => {
      e.preventDefault()
      const url = /^(https?:\/\/|mailto:)/i.test(link.url) ? link.url : `https://${link.url}`, x = getSelection()!
      box.current!.focus(); x.removeAllRanges(); x.addRange(link.range)
      if (x.isCollapsed) { const a = document.createElement('a'); a.href = url; a.textContent = url; run('insertHTML', a.outerHTML) } else run('createLink', url)
      setLink(undefined)
    }}><input autoFocus aria-label="Adresa odkazu" value={link.url} onChange={e => setLink({ ...link, url: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setLink(undefined) } }} /><button className="btn small">Vložit</button></form>}
    <div ref={box} className="editor" contentEditable suppressContentEditableWarning role="textbox" aria-multiline aria-label="Text zprávy" spellCheck={s.opt('spell')} style={{ fontFamily: s.opt('font') === 'system' ? undefined : FONTS[s.opt('font')]?.css, fontSize: s.opt('fontSize') }} onInput={save} onPaste={paste} />
  </>
}

/** Šifrování a podpis rozepsané zprávy. */
function Protect({ m, put }: { m: Message; put: (p: Partial<Message>) => void }) {
  const s = useStore(), way = s.cryptWay(m), own = s.keys.some(k => k.own && k.address === s.account(m.accountId)?.address.toLowerCase())
  useEffect(() => { void s.loadKeys().catch(() => {}) }, [])
  const text = way?.problem ?? (way?.encrypt ? 'Text i přílohy budou zašifrované, předmět zůstane čitelný.' : !own ? 'Účet ještě nemá vlastní klíč.' : '')
  return <div className="protect"><button type="button" className={`btn small${m.encrypt ? ' on' : ''}`} aria-pressed={!!m.encrypt} onClick={() => put({ encrypt: !m.encrypt })}><Lock size={14} />Šifrovat</button>
    <button type="button" className={`btn small${way?.sign ? ' on' : ''}`} aria-pressed={!!way?.sign} onClick={() => put({ sign: !way?.sign })}><ShieldCheck size={14} />Podepsat</button>
    {text && <span className={way?.problem ? 'error' : 'dim'} role="status">{text}</span>}{!own && <button type="button" className="btn small" onClick={() => s.openPage('extras')}>Přidat klíč</button>}</div>
}

export function Compose() {
  const s = useStore(), m = s.message(s.ui.composeId)
  const [tried, setTried] = useState(false), [min, setMin] = useState(false), [wide, setWide] = useState(false), picker = useRef<HTMLInputElement>(null)
  const [copy, setCopy] = useState(!!m?.cc || !!m?.bcc), [quote, setQuote] = useState<string>(), [start] = useState(!!m?.to), [drag, setDrag] = useState(false)
  if (!m || m.folder !== 'drafts') return null
  const files = s.files.get(m.id) ?? []
  const attach = async (list: File[]) => {
    const added = await Promise.all(list.map(async f => ({ name: f.name, size: f.size, data: (await read(f)).split(',')[1] ?? '' }))).catch(() => null)
    if (!added) return s.toast('Soubor nejde přečíst. Složku je potřeba nejdřív zabalit.')
    const all = [...(s.files.get(m.id) ?? []), ...added]
    if (all.reduce((n, f) => n + f.size, 0) > LIMIT) return s.toast('Přílohy mohou mít dohromady nejvýš 20 MB.')
    s.setFiles(m.id, all)
  }
  const put = (p: Partial<Message>) => s.update([m.id], () => p)
  const wrong = (v = '') => tried && !!v.trim() && !validRecipients(v), nobody = tried && !m.to.trim() && !m.cc.trim() && !m.bcc?.trim()
  const api = useRef<EditorApi | null>(null), [job, setJob] = useState<Job>()
  const insert = (html: string) => {
    const e = api.current!, x = getSelection()!
    e.box.focus(); if (e.range && e.box.contains(e.range.commonAncestorContainer)) { x.removeAllRanges(); x.addRange(e.range) } else x.collapse(e.box, 0)
    document.execCommand('insertHTML', false, html); e.save()
  }
  const [later, setLater] = useState<string>()
  const send = (at?: number) => { setTried(true); if (recipientsOk(m)) { s.send(m.id, false, at); setTried(false) } }
  return <div className={`compose${min ? ' min' : ''}${wide ? ' big' : ''}${drag ? ' dropping' : ''}`} role="dialog" aria-label="Nová zpráva"
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false) }}
    onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); setDrag(false); void attach([...e.dataTransfer.files]) } }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !s.solo) s.closeCompose(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send() } }}>
    {!s.solo && <header onDoubleClick={() => setWide(!wide)}><strong>{m.subject || 'Nová zpráva'}</strong>
      <button className="icon" aria-label={min ? 'Rozbalit' : 'Sbalit'} title={min ? 'Rozbalit' : 'Sbalit'} onClick={() => setMin(!min)}><Minus size={16} /></button>
      <button className="icon" aria-label="Uložit koncept a zavřít" title="Uložit koncept a zavřít" onClick={() => s.closeCompose()}><X size={16} /></button></header>}
    <div className="inner" hidden={min}>
      <div className="tools"><div className="split primary"><button disabled={s.ui.sending} title="⌘/Ctrl + Enter" onClick={() => send()}><Send size={18} /><span>{s.ui.sending ? 'Odesílám…' : 'Odeslat'}</span></button>
        {s.live && <Menu title="Odeslat později" className="arrow" items={[...laterTimes().map(([label, t]) => ({ label: `Odeslat: ${label.toLowerCase()}`, run: () => send(t) })), { label: 'Vlastní čas…', run: () => setLater(toInput(Date.now() + 86_400_000)) }]}><ChevronDown size={15} /></Menu>}</div>
        <button className="big" title="Přidat přílohu" onClick={() => picker.current?.click()}><Paperclip size={18} /><span>Příloha</span></button><input ref={picker} data-files type="file" multiple hidden onChange={e => { void attach([...e.target.files ?? []]); e.target.value = '' }} />
        <EditMenu api={api} id={m.id} start={j => { setJob(undefined); setTimeout(() => setJob(j)) }} />
        <Menu title="Podpis" className="big" items={[...(s.data.signatures ?? []).map(x => ({ label: x.name, run: () => s.putSignature(m.id, x) })), { label: 'Bez podpisu', run: () => s.putSignature(m.id) }, { label: 'Upravit podpisy…', run: () => s.openPage('signatures') }]}><Signature size={18} /><span>Podpis</span></Menu>
        <Menu title="Vložit šablonu" className="big" items={[...s.templates.map(t => ({ label: t.title, run: () => insert(textToHtml(s.fill(t, m))) })), { label: 'Upravit šablony…', run: () => s.openPage('templates') }]}><FileText size={18} /><span>Šablona</span></Menu>
        <button className="big last" aria-label="Zahodit koncept" title="Zahodit koncept" onClick={() => { if (!s.solo) s.set({ composeId: undefined }); s.discard(m.id) }}><Trash2 size={18} /></button></div>
      {job && <EditPanel job={job} api={api} close={() => setJob(undefined)} />}
      <label>Od<select value={m.accountId} onChange={e => s.setSender(m.id, e.target.value)}>{s.data.accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}</select>
        {!copy && <button type="button" className="more" onClick={() => setCopy(true)}>Kopie</button>}</label>
      {m.sendAt && <p className="later"><CalendarClock size={14} />Odejde {fmtDateTime(m.sendAt)}, až tohle okno zavřeš.<button type="button" className="btn small" onClick={() => put({ sendAt: undefined })}>Zrušit odeslání</button></p>}
      <AddressInput label="Komu" focus={!start} value={m.to} put={to => put({ to })} invalid={nobody || wrong(m.to)} />
      {nobody && <p className="error">Zadej aspoň jednoho příjemce.</p>}
      {copy && <><AddressInput label="Kopie" value={m.cc} put={cc => put({ cc })} invalid={wrong(m.cc)} /><AddressInput label="Skrytá" value={m.bcc ?? ''} put={bcc => put({ bcc })} invalid={wrong(m.bcc)} /></>}
      {(wrong(m.to) || wrong(m.cc) || wrong(m.bcc)) && <p className="error">Některá adresa není platná. Více adres odděl čárkou.</p>}
      <label>Předmět<input value={m.subject} onChange={e => put({ subject: e.target.value })} /></label>
      {s.live && (s.opt('crypt') || m.encrypt) && <Protect m={m} put={put} />}
      {(files.length > 0 || m.forwardOf && m.attachments.length > 0) && <div className="files">
        {m.forwardOf && m.attachments.map((a, i) => <span className="chip" key={`o${i}`}>{a.name}</span>)}
        {files.map((f, i) => <span className="chip" key={i}>{f.name}<button aria-label={`Odebrat ${f.name}`} onClick={() => { s.setFiles(m.id, files.filter((_, n) => n !== i)) }}><X size={12} /></button></span>)}
      </div>}
      <div className="writing"><Editor m={m} focus={start} put={put} api={api} />
        {m.quoteText && <div className="quote"><button type="button" className="btn small" aria-expanded={quote !== undefined} onClick={() => quote === undefined ? void s.quote(m).then(setQuote) : setQuote(undefined)}>{quote === undefined ? 'Zobrazit citovanou zprávu' : 'Skrýt citaci'}</button>
          <button type="button" className="btn small" onClick={() => { put({ quoteText: undefined }); setQuote(undefined) }}>Odebrat citaci</button>
          {quote !== undefined && <HtmlMail html={quote} images={false} />}</div>}</div>
      <footer><span className="dim">{!s.live ? 'Ukázka, nic neodejde.' : 'Koncept se ukládá sám.'}</span>
        <label className="await">Když nepřijde odpověď, připomenout<select aria-label="Připomenout zprávu bez odpovědi" value={m.watchDays ?? ''} onChange={e => put({ watchDays: +e.target.value || undefined })}><option value="">nikdy</option>{WAIT.map(([d, t]) => <option key={d} value={d}>{t}</option>)}</select></label></footer>
      {later !== undefined && <Modal title="Odeslat později" close={() => setLater(undefined)}><label>Datum a čas<input type="datetime-local" value={later} onChange={e => setLater(e.target.value)} /></label>
        <p className="dim">V tu chvíli musí být počítač zapnutý a MailPoint spuštěný. Jinak zpráva odejde hned po dalším spuštění.</p>
        <footer><button className="btn primary" disabled={!(new Date(later).getTime() > Date.now())} onClick={() => { const t = new Date(later).getTime(); setLater(undefined); send(t) }}>Naplánovat</button></footer></Modal>}
    </div>
  </div>
}
