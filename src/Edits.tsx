import { useEffect, useRef, useState, type RefObject } from 'react'
import { Check, Sparkles, SpellCheck, X } from 'lucide-react'
import { AI_LIMIT, AI_TASKS, pickModel, prompt, tidy, writePrompt, type AiStatus } from './core/model'
import { diffWords, fix, LIMIT, patchTexts, TASKS, words, type Checked, type Task } from './core/text'
import { escapeHtml, htmlToText, textToHtml } from './core/html'
import { Menu, store, useStore } from './ui'

export interface EditorApi { box: HTMLDivElement; range?: Range; save(): void }
const inner = (r: Range) => { const d = document.createElement('div'); d.append(r.cloneContents()); return d }
const BLOCK = 'div,p,li,ul,ol,h1,h2,h3,h4,td,tr,blockquote,pre'
/** Kousky textu a u každého, jestli před ním začíná nový řádek. */
function pieces(el: Node) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), nodes: Text[] = [], breaks: boolean[] = []
  let line = true, block: Element | null | undefined
  while (w.nextNode()) {
    const n = w.currentNode
    if (n.nodeType !== 3) { if ((n as Element).matches(`br,img,${BLOCK}`)) line = true; continue }
    const b = n.parentElement?.closest(BLOCK)
    nodes.push(n as Text); breaks.push(line || b !== block); block = b; line = false
  }
  return { nodes, breaks }
}

/** Označený text, jinak celý vlastní text bez podpisu a prázdných řádků na konci. */
function target({ box, range }: EditorApi): { range: Range; blocks: boolean } | undefined {
  if (range && !range.collapsed && box.contains(range.commonAncestorContainer) && range.toString().trim()) {
    const top = (n: Node) => { while (n.parentNode && n.parentNode !== box) n = n.parentNode; return n }
    const a = range.startContainer === box ? box.childNodes[range.startOffset] : top(range.startContainer), b = range.endContainer === box ? box.childNodes[range.endOffset - 1] : top(range.endContainer)
    if (a && a === b) return { range: range.cloneRange(), blocks: false }
    if (a && b) { const r = document.createRange(); r.setStartBefore(a); r.setEndAfter(b); return { range: r, blocks: true } }
  }
  const sign = box.querySelector('.mp-signature')
  let last = sign && sign.parentNode === box ? sign.previousSibling : box.lastChild
  while (last && !last.textContent?.trim() && !(last as Element).querySelector?.('img')) last = last.previousSibling
  if (!last) return
  const r = document.createRange(); r.setStart(box, 0); r.setEndAfter(last)
  return { range: r, blocks: true }
}
/** Volitelný model; bez něj zůstanou jen úpravy podle pravidel a nic se nenabízí. */
function useModel() {
  const s = useStore(), [st, setSt] = useState<AiStatus>()
  useEffect(() => {
    const load = () => void s.backend?.call<AiStatus>('ai.status').then(setSt, () => {})
    load(); addEventListener('focus', load); return () => removeEventListener('focus', load)
  }, [])
  return st && pickModel(st, s.opt('aiModel'))
}
export interface Job { id: string; task: Task; text: string; range?: Range; blocks: boolean; model?: string }
export function EditMenu({ api, id, start }: { api: RefObject<EditorApi | null>; id: string; start: (j: Job) => void }) {
  const model = useModel()
  const go = (task: Task) => {
    if (task.id === 'write') return start({ id, task, text: '', blocks: true, model })
    const t = target(api.current!)
    if (!t) return store.toast('Nejdřív něco napiš, pak to půjde upravit.')
    const text = htmlToText(inner(t.range).innerHTML)
    if (text.length > LIMIT) return store.toast('Text je na jedno zpracování moc dlouhý. Označ jen jeho část.')
    start({ id, task, text, model, ...t })
  }
  return <Menu title="Opravit nebo upravit text" className="big" items={[...TASKS, ...(model ? AI_TASKS : [])].map(t => ({ label: t.label, run: () => go(t) }))}><SpellCheck size={18} /><span>Úpravy</span></Menu>
}
const same = (a: string, b: string) => words(a).join(' ') === words(b).join(' ')

/** Výsledek se nejdřív ukáže a do zprávy se dostane až po potvrzení. */
export function EditPanel({ job, api, close }: { job: Job; api: RefObject<EditorApi | null>; close: () => void }) {
  const s = useStore(), { task, model } = job, only = AI_TASKS.some(t => t.id === task.id), [busy, setBusy] = useState(false), [ai, setAi] = useState(only), [wish, setWish] = useState(''), turn = useRef(0)
  const [out, setOut] = useState<string>(), [open, setOpen] = useState<Record<string, string[]>>({}), [note, setNote] = useState(task.note ?? ''), box = useRef<HTMLElement>(null)
  const running = useRef(false); running.current = busy
  const stop = () => { turn.current++; setBusy(false); void s.backend?.call('ai.stop', { what: 'run' }).catch(() => {}) }
  const ask = async () => {
    if (job.text.length > AI_LIMIT) return setNote('Na AI je text moc dlouhý. Označ jen jeho část.')
    const n = ++turn.current, m = s.message(job.id)!; setBusy(true); setNote('')
    try {
      const p = task.id === 'write' ? writePrompt(wish, m, s.account(m.accountId)?.fullName ?? '', !!m.html?.includes('mp-signature')) : prompt(task.id, job.text)
      const r = await s.backend!.call<{ text: string }>('ai.run', { model, ...p })
      if (n === turn.current) { setOut(tidy(r.text, job.text)); setOpen({}); setAi(true); setNote('Napsala AI. Zkontroluj, že text odpovídá.') }
    } catch (e) { if (n === turn.current) setNote(e instanceof Error ? e.message : String(e)) } finally { if (n === turn.current) setBusy(false) }
  }
  useEffect(() => () => { if (running.current) stop() }, [])
  useEffect(() => {
    let on = true
    if (only) { if (task.id !== 'write') void ask(); return }
    box.current?.focus()
    if (task.run) { setOut(task.run(job.text)); return }
    const check = (list: string[]) => s.backend ? s.backend.call<Checked>('spell.check', { words: list }) : Promise.resolve({})
    fix(job.text, check, w => s.known(w), job.blocks).then(r => {
      if (!on) return
      setOut(r.text); setOpen(r.open)
      setNote(!s.backend ? 'V ukázce v prohlížeči se kontrolují jen mezery, čárky a časté chyby.' : r.foreign ? 'Text asi není česky, slova se proto nekontrolovala.' : '')
    }, e => on && setNote(`Kontrola se nepovedla: ${e instanceof Error ? e.message : String(e)}`))
    return () => { on = false }
  }, [])
  const apply = () => {
    const { box, save } = api.current!, before = { html: box.innerHTML, body: s.message(job.id)?.body ?? '' }, id = job.id
    let { range } = job
    // Text se mohl mezitím změnit; přepsalo by se něco jiného, než co panel ukazuje.
    if (range && (!box.contains(range.commonAncestorContainer) || htmlToText(inner(range).innerHTML) !== job.text)) return s.toast('Text se mezitím změnil. Spusť úpravu znovu.')
    let html = job.blocks ? textToHtml(out!) : escapeHtml(out!).replace(/\n/g, '<br>')
    if (!range) { range = document.createRange(); range.setStart(box, 0); range.collapse(true) } else if (keeps) {
      const el = inner(range), { nodes, breaks } = pieces(el), next = patchTexts(nodes.map(t => t.data), el.querySelector('li') ? out!.replace(/^- /gm, '') : out!, breaks)
      nodes.forEach((t, i) => { t.data = next[i].replace(/(\S)[ \u00a0]{2,}(?=\S)/g, '$1 ') }); html = el.innerHTML
    }
    range.deleteContents(); range.insertNode(range.createContextualFragment(html)); save(); close()
    s.toast('Text je upravený.', undefined, { label: 'Zpět', run: () => { s.update([id], () => before); s.set({ toast: undefined, action: undefined }) } })
  }
  // Prodloužení a zkrácení mění odstavce, ostatní úpravy zachovají formátování.
  const keeps = task.id === 'fix' || !ai && !['longer', 'shorter'].includes(task.id)
  const lost = !keeps && out !== undefined && !!job.range && !!inner(job.range).querySelector('img,a,b,strong,i,em,u,li,span[style]')
  const change = (word: string, to: string) => { setOut(out!.replace(new RegExp(`(^|[^\\p{L}])${word}(?!\\p{L})`, 'gu'), (_, pre: string) => pre + to)); forget(word) }
  const forget = (word: string) => { const { [word]: _, ...rest } = open; setOpen(rest) }
  const left = Object.keys(open).length, nothing = out !== undefined && same(out, job.text)
  return <section className="ai" aria-label="Úprava textu" tabIndex={-1} ref={box} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}>
    <header><SpellCheck size={16} /><strong>{task.done}</strong>{busy ? <span className="dim" role="status">AI píše…</span> : out === undefined && !note && !only && <span className="dim" role="status">Kontroluji…</span>}<button type="button" className="icon" aria-label="Zavřít úpravu" title="Zavřít" onClick={close}><X size={16} /></button></header>
    {task.id === 'write' && <form onSubmit={e => { e.preventDefault(); if (wish.trim() && !busy) void ask() }}><input autoFocus aria-label="Zadání pro AI" placeholder="Např. poděkuj a navrhni schůzku ve středu" value={wish} onChange={e => setWish(e.target.value)} /><button className="btn primary" disabled={!wish.trim() || busy}>Napsat</button></form>}
    {out !== undefined && (nothing && !left ? <p role="status">{task.id === 'fix' ? 'Žádná chyba se nenašla.' : 'Tady není co změnit.'}</p> : <div className="out">{marked(job.text, out, (word, key) => {
      const list = open[word]
      return list && <Menu key={key} className="unsure" title={`Neznámé slovo ${word}`} items={[...list.map(x => ({ label: x, run: () => change(word, x) })), { label: 'Nechat, jak je', run: () => forget(word) }, { label: 'Přidat do slovníku', run: () => { s.learn(word, true); forget(word) } }]}>{word}</Menu>
    })}</div>)}
    {left > 0 && <p className="dim">Podtržená slova slovník nezná. Klikni na ně a vyber opravu.</p>}
    {note && <p className="dim">{note}</p>}
    {lost && <p className="dim">Tučné písmo, odkazy a obrázky v upravené části se nahradí prostým textem.</p>}
    <footer>{out !== undefined && !nothing && <button type="button" className="btn primary" onClick={apply}><Check size={15} />Použít</button>}
      {model && task.id !== 'write' && (busy ? <button type="button" className="btn" onClick={stop}>Zastavit AI</button> : <button type="button" className="btn" onClick={() => void ask()}><Sparkles size={14} />{ai && out !== undefined ? 'Zkusit znovu' : 'Zkusit s AI'}</button>)}<button type="button" className="btn" onClick={close}>{nothing ? 'Zavřít' : 'Zrušit'}</button></footer>
  </section>
}
/** Změněná slova zvýrazní přímo v novém textu, u neznámých nabídne opravu. */
function marked(before: string, after: string, unsure: (word: string, key: string) => React.ReactNode) {
  const d = diffWords(words(before), words(after)).filter(x => x.kind !== 'del')
  let i = 0
  return after.split(/(\s+)/).map((x, n) => {
    if (!/\S/.test(x)) return x
    const inside = x.split(/(\p{L}+)/u).map((w, k) => unsure(w, `${n}-${k}`) || w)
    return d[i++]?.kind === 'add' ? <mark key={n}>{inside}</mark> : <span key={n}>{inside}</span>
  })
}
