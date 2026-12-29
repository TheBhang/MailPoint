import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { decodeText } from './core/contacts'
import type { Message } from './core/types'
import { store } from './ui'

const IMAGES: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', bmp: 'bmp', svg: 'svg+xml', ico: 'x-icon', avif: 'avif' }
const kind = (name: string) => { const x = name.toLowerCase().split('.').pop()!; return x === 'pdf' ? 'pdf' : IMAGES[x] ? 'image' : /^(txt|csv|log|md|json|xml|ics|vcf|ini|yml|yaml)$/.test(x) ? 'text' : undefined }
export const canPreview = (name: string) => !!kind(name)

/** Stránky se kreslí, až když se k nim dojede. */
function Pdf({ data, fail }: { data: Uint8Array; fail: (e: string) => void }) {
  const box = useRef<HTMLDivElement>(null), [pages, setPages] = useState(0)
  useEffect(() => {
    let on = true, close = () => {}
    void (async () => {
      const pdf = await import('pdfjs-dist/legacy/build/pdf.min.mjs')
      pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default
      // Skripty v souboru se nespouštějí a nic se nestahuje z internetu.
      const task = pdf.getDocument({ data, isEvalSupported: false, enableXfa: false, disableAutoFetch: true, standardFontDataUrl: '/pdf-fonts/' })
      close = () => void task.destroy()
      const doc = await task.promise
      if (!on) return close()
      setPages(doc.numPages)
      const first = await doc.getPage(1), size = first.getViewport({ scale: 1 }), width = Math.min(box.current!.clientWidth - 24, 900)
      const seen = new IntersectionObserver(list => list.forEach(async x => {
        if (!x.isIntersecting) return
        const c = x.target as HTMLCanvasElement; seen.unobserve(c)
        const page = await doc.getPage(Number(c.dataset.page)), v = page.getViewport({ scale: 1 }), scale = width / v.width, sharp = Math.min(devicePixelRatio || 1, 2), view = page.getViewport({ scale: scale * sharp })
        c.width = view.width; c.height = view.height; c.style.height = `${v.height * scale}px`
        await page.render({ canvasContext: c.getContext('2d')!, viewport: view }).promise; c.dataset.done = '1'
      }), { root: box.current, rootMargin: '600px' })
      for (let n = 1; n <= doc.numPages; n++) { const c = document.createElement('canvas'); c.dataset.page = String(n); c.style.width = `${width}px`; c.style.height = `${size.height * width / size.width}px`; box.current!.append(c); seen.observe(c) }
      const stop = close; close = () => { seen.disconnect(); stop() }
    })().catch(e => on && fail(e?.name === 'PasswordException' ? 'PDF je chráněné heslem. Ulož ho a otevři v jiném programu.' : 'PDF se nepodařilo zobrazit. Zkus ho uložit a otevřít v jiném programu.'))
    return () => { on = false; close(); if (box.current) box.current.innerHTML = '' }
  }, [data])
  return <><div className="pdf" ref={box} />{pages > 1 && <span className="pages">Stran: {pages}</span>}</>
}

export function Preview({ m, index, go, save, close }: { m: Message; index: number; go: (i: number) => void; save: (i: number) => void; close: () => void }) {
  const a = m.attachments[index], [data, setData] = useState<Uint8Array>(), [error, setError] = useState(''), box = useRef<HTMLDivElement>(null)
  const list = m.attachments.flatMap((x, i) => canPreview(x.name) ? [i] : []), at = list.indexOf(index), k = kind(a.name)
  useEffect(() => { box.current?.focus() }, [])
  useEffect(() => {
    let on = true; setData(undefined); setError('')
    store.backend!.call<{ data: string }>('mail.attachment', { id: m.id, index: a.index ?? index, open: m.opened }).then(f => on && setData(Uint8Array.from(atob(f.data), c => c.charCodeAt(0))), e => on && setError(String(e.message ?? e)))
    return () => { on = false }
  }, [m.id, index])
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!data || k !== 'image') return setUrl(undefined)
    const r = new FileReader(); r.onload = () => setUrl(String(r.result)); r.readAsDataURL(new Blob([data as BlobPart], { type: `image/${IMAGES[a.name.toLowerCase().split('.').pop()!]}` }))
    return () => { r.onload = null }
  }, [data])
  const key = (e: React.KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft' && at > 0) go(list[at - 1]); if (e.key === 'ArrowRight' && at < list.length - 1) go(list[at + 1]) }
  return createPortal(<div className="overlay preview" role="dialog" aria-modal="true" aria-label={`Náhled ${a.name}`} tabIndex={-1} ref={box} onKeyDown={key}>
    <header><strong>{a.name}</strong>{list.length > 1 && <span className="dim">{at + 1} z {list.length}</span>}<span className="grow" />
      <button className="btn" onClick={() => save(index)}><Download size={14} />Uložit</button><button className="icon" title="Zavřít" aria-label="Zavřít náhled" onClick={close}><X size={18} /></button></header>
    <div className="stage" onClick={e => e.target === e.currentTarget && close()}>
      {error ? <p className="error" role="alert">{error}</p> : !data ? <p className="dim">Načítám…</p>
        : k === 'pdf' ? <Pdf key={index} data={data} fail={setError} /> : k === 'image' ? url && <img src={url} alt={a.name} onError={() => setError('Obrázek se nepodařilo zobrazit.')} />
          : <pre>{decodeText(data.buffer as ArrayBuffer).slice(0, 500_000)}</pre>}</div>
    {at > 0 && <button className="icon side" title="Předchozí příloha" aria-label="Předchozí příloha" onClick={() => go(list[at - 1])}><ChevronLeft size={22} /></button>}
    {at < list.length - 1 && <button className="icon side next" title="Další příloha" aria-label="Další příloha" onClick={() => go(list[at + 1])}><ChevronRight size={22} /></button>}
  </div>, document.body)
}
