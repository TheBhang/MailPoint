import { useEffect, useRef, useState } from 'react'
import { Bold, Eraser, Image, Italic, Link, List, ListOrdered, Minus, Paperclip, Send, Strikethrough, Trash2, Underline, X } from 'lucide-react'
import { fold, recipientsOk, splitList, validRecipients } from './core/store'
import { textToHtml } from './core/html'
import type { Message } from './core/types'
import { HtmlMail } from './Mail'
import { cleanHtml, Menu, useStore } from './ui'

const LIMIT = 20 * 1048576
const read = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f) })

function AddressInput({ label, value, put, invalid, focus }: { label: string; value: string; put: (v: string) => void; invalid: boolean; focus?: boolean }) {
  const s = useStore(), [open, setOpen] = useState(false), [at, setAt] = useState(0)
  const parts = value.split(/[,;]/), q = fold(parts[parts.length - 1].trim()), used = splitList(value).slice(0, -1).map(x => x.toLowerCase())
  const list = open && q.length > 0 ? s.contacts.filter(c => !used.includes(c.address) && fold(`${c.name} ${c.address}`).split(/[\s@.]+/).concat(c.address).some(w => w.startsWith(q)) && c.address !== q).slice(0, 6) : []
  const pick = (a: string) => { put([...parts.slice(0, -1).map(x => x.trim()), a].join(', ') + ', '); setAt(0) }
  return <label className="address">{label}<input autoFocus={focus} type="text" inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} aria-invalid={invalid} role="combobox" aria-expanded={list.length > 0}
    onChange={e => { put(e.target.value); setOpen(true); setAt(0) }} onBlur={() => { setOpen(false); if (/[,;]\s*$/.test(value)) put(value.replace(/[,;\s]+$/, '')) }}
    onKeyDown={e => {
      if (!list.length) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length) }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(list[at].address) }
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) }
    }} />
    {list.length > 0 && <span className="suggest" role="listbox">{list.map((c, i) => <button type="button" key={c.address} role="option" aria-selected={i === at} className={i === at ? 'on' : ''} onMouseDown={e => { e.preventDefault(); pick(c.address) }}><strong>{c.name || c.address}</strong> {c.name && c.address}</button>)}</span>}</label>
}

/** Text spravuje prohlížeč; Reactu se jen hlásí změny. */
function Editor({ m, focus, put }: { m: Message; focus: boolean; put: (p: Partial<Message>) => void }) {
  const s = useStore(), box = useRef<HTMLDivElement>(null), last = useRef<string>(undefined), [link, setLink] = useState<{ range: Range; url: string }>()
  useEffect(() => {
    if (m.html === last.current) return
    box.current!.innerHTML = cleanHtml(m.html ?? textToHtml(m.body))
    if (last.current === undefined && focus) { box.current!.focus(); getSelection()?.collapse(box.current!, 0) }
    last.current = m.html
  }, [m.html])
  const save = () => { const b = box.current!; last.current = b.innerHTML; put({ html: b.innerHTML, body: b.innerText.replace(/\u00a0/g, ' ') }) }
  const run = (cmd: string, value?: string) => { box.current!.focus(); document.execCommand('styleWithCSS', false, 'true'); document.execCommand(cmd, false, value); save() }
  const images = async (files: File[]) => {
    for (const f of files) {
      if (f.size > 5 * 1048576) { s.toast('Obrázek v textu může mít nejvýš 5 MB. Větší přidej jako přílohu.'); continue }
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
      {tool('Tučně', <Bold size={15} />, () => run('bold'))}{tool('Kurzíva', <Italic size={15} />, () => run('italic'))}{tool('Podtržení', <Underline size={15} />, () => run('underline'))}{tool('Přeškrtnutí', <Strikethrough size={15} />, () => run('strikeThrough'))}
      {tool('Odrážky', <List size={15} />, () => run('insertUnorderedList'))}{tool('Číslování', <ListOrdered size={15} />, () => run('insertOrderedList'))}
      {tool('Odkaz', <Link size={15} />, () => { const x = getSelection(); if (x?.rangeCount && box.current!.contains(x.anchorNode)) setLink({ range: x.getRangeAt(0).cloneRange(), url: 'https://' }) })}
      {tool('Obrázek do textu', <Image size={15} />, () => picker.current?.click())}
      <Menu title="Barva textu" className="icon" items={[['Červená', '#c4302b'], ['Modrá', '#2563c9'], ['Zelená', '#23813f'], ['Oranžová', '#b8641b']].map(([label, c]) => ({ label, icon: <span className="dot" style={{ background: c }} />, run: () => run('foreColor', c) }))}><span className="ink">A</span></Menu>
      {tool('Odstranit formátování', <Eraser size={15} />, () => run('removeFormat'))}
      <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={e => { void images([...e.target.files ?? []]); e.target.value = '' }} />
    </div>
    {link && <form className="linkbar" onSubmit={e => {
      e.preventDefault()
      const url = /^(https?:\/\/|mailto:)/i.test(link.url) ? link.url : `https://${link.url}`, x = getSelection()!
      box.current!.focus(); x.removeAllRanges(); x.addRange(link.range)
      if (x.isCollapsed) { const a = document.createElement('a'); a.href = url; a.textContent = url; run('insertHTML', a.outerHTML) } else run('createLink', url)
      setLink(undefined)
    }}><input autoFocus aria-label="Adresa odkazu" value={link.url} onChange={e => setLink({ ...link, url: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setLink(undefined) } }} /><button className="btn small">Vložit</button></form>}
    <div ref={box} className="editor" contentEditable suppressContentEditableWarning role="textbox" aria-multiline aria-label="Text zprávy" onInput={save} onPaste={paste} />
  </>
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
    s.files.set(m.id, all); s.set({})
  }
  const put = (p: Partial<Message>) => s.update([m.id], () => p)
  const wrong = (v = '') => tried && !!v.trim() && !validRecipients(v), nobody = tried && !m.to.trim() && !m.cc.trim() && !m.bcc?.trim()
  const send = () => { setTried(true); if (recipientsOk(m)) { s.send(m.id); setTried(false) } }
  return <div className={`compose${min ? ' min' : ''}${wide ? ' big' : ''}${drag ? ' dropping' : ''}`} role="dialog" aria-label="Nová zpráva"
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false) }}
    onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); setDrag(false); void attach([...e.dataTransfer.files]) } }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') s.closeCompose(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send() } }}>
    <header onDoubleClick={() => setWide(!wide)}><strong>{m.subject || 'Nová zpráva'}</strong>
      <button className="icon" aria-label={min ? 'Rozbalit' : 'Sbalit'} title={min ? 'Rozbalit' : 'Sbalit'} onClick={() => setMin(!min)}><Minus size={16} /></button>
      <button className="icon" aria-label="Uložit koncept a zavřít" title="Uložit koncept a zavřít" onClick={() => s.closeCompose()}><X size={16} /></button></header>
    <div className="inner" hidden={min}>
      <label>Od<select value={m.accountId} onChange={e => s.setSender(m.id, e.target.value)}>{s.data.accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}</select>
        {!copy && <button type="button" className="more" onClick={() => setCopy(true)}>Kopie</button>}</label>
      <AddressInput label="Komu" focus={!start} value={m.to} put={to => put({ to })} invalid={nobody || wrong(m.to)} />
      {nobody && <p className="error">Zadej aspoň jednoho příjemce.</p>}
      {copy && <><AddressInput label="Kopie" value={m.cc} put={cc => put({ cc })} invalid={wrong(m.cc)} /><AddressInput label="Skrytá" value={m.bcc ?? ''} put={bcc => put({ bcc })} invalid={wrong(m.bcc)} /></>}
      {(wrong(m.to) || wrong(m.cc) || wrong(m.bcc)) && <p className="error">Některá adresa není platná. Více adres odděl čárkou.</p>}
      <label>Předmět<input value={m.subject} onChange={e => put({ subject: e.target.value })} /></label>
      {(files.length > 0 || m.forwardOf && m.attachments.length > 0) && <div className="files">
        {m.forwardOf && m.attachments.map((a, i) => <span className="chip" key={`o${i}`}>{a.name}</span>)}
        {files.map((f, i) => <span className="chip" key={i}>{f.name}<button aria-label={`Odebrat ${f.name}`} onClick={() => { s.files.set(m.id, files.filter((_, n) => n !== i)); s.set({}) }}><X size={12} /></button></span>)}
      </div>}
      <div className="writing"><Editor m={m} focus={start} put={put} />
        {m.quoteText && <div className="quote"><button type="button" className="btn small" aria-expanded={quote !== undefined} onClick={() => quote === undefined ? void s.quote(m).then(setQuote) : setQuote(undefined)}>{quote === undefined ? 'Zobrazit citovanou zprávu' : 'Skrýt citaci'}</button>
          <button type="button" className="btn small" onClick={() => { put({ quoteText: undefined }); setQuote(undefined) }}>Odebrat citaci</button>
          {quote !== undefined && <HtmlMail html={quote} images={false} />}</div>}</div>
      <footer><button className="btn primary" disabled={s.ui.sending} title="⌘/Ctrl + Enter" onClick={send}><Send size={14} />{s.ui.sending ? 'Odesílám…' : 'Odeslat'}</button>
        <button className="btn" onClick={() => picker.current?.click()}><Paperclip size={14} />Příloha</button><input ref={picker} type="file" multiple hidden onChange={e => { void attach([...e.target.files ?? []]); e.target.value = '' }} />
        <span className="dim">{!s.live ? 'Ukázka, nic neodejde.' : files.length ? 'Přílohy zůstanou jen do zavření aplikace.' : 'Koncept se ukládá sám.'}</span>
        <button className="icon" aria-label="Zahodit koncept" title="Zahodit koncept" onClick={() => { s.set({ composeId: undefined }); s.discard(m.id) }}><Trash2 size={16} /></button></footer>
    </div>
  </div>
}
