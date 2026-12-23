import { useEffect, useRef, useState, type RefObject } from 'react'
import { Check, RotateCcw, Sparkles, X } from 'lucide-react'
import { diffWords, LIMIT, patchTexts, pickModel, prompt, TASKS, tidy, words, writePrompt, type AiStatus, type Task } from './core/ai'
import { escapeHtml, htmlToText, textToHtml } from './core/html'
import type { Message } from './core/types'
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
export function AiMenu({ api, m, start }: { api: RefObject<EditorApi | null>; m: Message; start: (j: Job) => void }) {
  const go = (task?: Task) => {
    const e = api.current!
    if (!task) return start({ m })
    const t = target(e)
    if (!t) return store.toast('Nejdřív něco napiš, AI pak text upraví.')
    const text = htmlToText(inner(t.range).innerHTML)
    if (text.length > LIMIT) return store.toast('Text je na jedno zpracování moc dlouhý. Označ jen jeho část.')
    start({ m, task, text, ...t })
  }
  return <Menu title="Upravit text pomocí AI" className="big" items={[...TASKS.map(t => ({ label: t.label, run: () => go(t) })), { label: 'Napsat podle zadání…', run: () => go() }, { label: 'Nastavení AI…', run: () => store.openPage('ai') }]}><Sparkles size={18} /><span>AI</span></Menu>
}
export interface Job { m: Message; task?: Task; text?: string; range?: Range; blocks?: boolean }

/** Výsledek se nejdřív ukáže a do zprávy se dostane až po potvrzení. */
export function AiPanel({ job, api, close }: { job: Job; api: RefObject<EditorApi | null>; close: () => void }) {
  const s = useStore(), { task } = job, [wish, setWish] = useState(''), [state, setState] = useState<{ busy?: boolean; out?: string; error?: string; setup?: boolean }>({}), turn = useRef(0)
  const run = async () => {
    const n = ++turn.current, set = (x: typeof state) => { if (n === turn.current) setState(x) }
    set({ busy: true })
    try {
      if (!s.backend) return set({ setup: true, error: 'AI funguje v aplikaci MailPoint, v ukázce v prohlížeči ne.' })
      const st = await s.backend.call<AiStatus>('ai.status'), model = pickModel(st, s.opt('aiModel'))
      if (!st.running || !model) return set({ setup: true, error: st.running ? 'Chybí jazykový model.' : 'Program Ollama neběží, nebo ještě není nainstalovaný.' })
      if (n !== turn.current) return
      const p = task ? prompt(task, job.text!) : writePrompt(wish, job.m, s.account(job.m.accountId)?.fullName ?? '', !!job.m.html?.includes('mp-signature'))
      set({ out: tidy((await s.backend.call<{ text: string }>('ai.run', { model, ...p })).text, job.text) })
    } catch (e) { set({ error: e instanceof Error ? e.message : String(e) }) }
  }
  const stop = () => { turn.current++; void s.backend?.call('ai.stop', { what: 'run' }).catch(() => {}) }
  useEffect(() => { if (task) void run(); return () => { if (busy.current) stop() } }, [])
  const busy = useRef(false); busy.current = !!state.busy
  const apply = () => {
    const { box, save } = api.current!, before = { html: box.innerHTML, body: job.m.body }, id = job.m.id
    let { range } = job, html = textToHtml(state.out!)
    if (range) {
      // Text se mohl mezitím změnit; přepsat by se dalo něco jiného, než co AI viděla.
      if (!box.contains(range.commonAncestorContainer) || htmlToText(inner(range).innerHTML) !== job.text) return s.toast('Text se mezitím změnil. Spusť úpravu znovu.')
      if (task!.id === 'fix') {
        const el = inner(range), { nodes, breaks } = pieces(el), next = patchTexts(nodes.map(t => t.data), el.querySelector('li') ? state.out!.replace(/^[-•*] /gm, '') : state.out!, breaks)
        nodes.forEach((t, i) => { t.data = next[i] }); html = el.innerHTML
      } else if (!job.blocks) html = escapeHtml(state.out!).replace(/\n/g, '<br>')
    } else { range = document.createRange(); range.setStart(box, 0); range.collapse(true) }
    range.deleteContents(); range.insertNode(range.createContextualFragment(html)); save(); close()
    s.toast('Text je upravený.', undefined, { label: 'Zpět', run: () => { s.update([id], () => before); s.set({ toast: undefined, action: undefined }) } })
  }
  const lost = job.range && task?.id !== 'fix' && !!inner(job.range).querySelector('img,a,b,strong,i,em,u,li,span[style]')
  return <section className="ai" aria-label="AI" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}>
    <header><Sparkles size={15} /><strong>{task?.done ?? 'Napsat podle zadání'}</strong>{state.busy && <span className="dim" role="status">AI píše…</span>}<button type="button" className="icon" aria-label="Zavřít AI" title="Zavřít" onClick={close}><X size={16} /></button></header>
    {!task && <form onSubmit={e => { e.preventDefault(); if (wish.trim() && !state.busy) void run() }}><input autoFocus aria-label="Zadání pro AI" placeholder={job.m.quoteText ? 'Např. poděkuj a navrhni schůzku ve středu' : 'Např. pozvi tým na poradu v pondělí v 10'} value={wish} onChange={e => setWish(e.target.value)} /><button className="btn primary" disabled={!wish.trim() || state.busy}>Napsat</button></form>}
    {state.error && <p className="error">{state.error}{state.setup && <> <button type="button" className="btn small" onClick={() => { close(); s.openPage('ai') }}>Nastavit AI</button></>}</p>}
    {state.out !== undefined && <><div className="out">{task?.id === 'fix' ? words(state.out).join(' ') === words(job.text!).join(' ') ? 'AI nenašla žádnou chybu.' : marked(job.text!, state.out) : state.out}</div>
      {lost && <p className="dim">Tučné písmo, odkazy a obrázky v upravené části se nahradí prostým textem.</p>}</>}
    <footer>{state.busy ? <button type="button" className="btn" onClick={close}>Zrušit</button> : <>
      {state.out !== undefined && <button type="button" className="btn primary" onClick={apply}><Check size={15} />Použít</button>}
      {(state.out !== undefined || state.error && !state.setup) && <button type="button" className="btn" onClick={() => void run()}><RotateCcw size={14} />Zkusit znovu</button>}</>}</footer>
  </section>
}
/** Opravená slova zvýrazní přímo v novém textu. */
function marked(before: string, after: string) {
  const d = diffWords(words(before), words(after)).filter(x => x.kind !== 'del')
  let i = 0
  return after.split(/(\s+)/).map((x, n) => /\S/.test(x) && d[i++]?.kind === 'add' ? <mark key={n}>{x}</mark> : x)
}
