import { arrival, makeSample, ME } from './sample'
import { SignedOut, type Backend } from './backend'
import { merge, type Doc } from './merge'
import { occurrences } from './calendar'
import { signatureHtml, textToHtml } from './html'
import type { Account, CalendarEvent, Contact, Filter, Folder, FolderInfo, MailData, Message, OutFile, Role, Rule, View } from './types'
import { FOLDERS, uid } from './types'

export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const fmtDateTime = (t: number) =>
  new Date(t).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
export const splitList = (s: string) => s.split(/[,;]/).map(x => x.trim()).filter(Boolean)
export const parseView = (view: View) => { const [kind, a = '', ...f] = view.split(':'); return { kind, a, f: f.join(':') } }
const say = (e: unknown) => e instanceof Error ? e.message : String(e)
export const FIND = /^(od|predmet|stitek|je|ma):/
export const validRecipients = (s: string) => {
  const list = splitList(s)
  return list.length > 0 && list.every(a => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? a))
}

/** Stačí kterékoli z polí Komu, Kopie a Skrytá kopie, ale všechna vyplněná musí být platná. */
export const recipientsOk = (m: Message) => { const all = [m.to, m.cc, m.bcc ?? ''].filter(x => x.trim()); return all.length > 0 && all.every(validRecipients) }

export interface UI {
  section: 'mail' | 'calendar' | 'tasks'
  view: View; selection: string[]; search: string; filter: Filter
  composeId?: string; event?: CalendarEvent; dialog?: 'rules' | 'labels' | 'accounts' | 'settings' | 'look' | 'commands'
  toast?: string; undo?: Message[]; action?: { label: string; run: () => void }
  /** Potvrzení před krokem, který nejde vrátit. */
  ask?: { title: string; text: string; label: string; run: () => void }
  /** Zprávy čekající na výběr cílové složky. */
  moving?: string[]
  /** Hledat ve všech složkách, ne jen v otevřené. */
  everywhere: boolean; searching?: boolean
  /** Aplikace bez účtu: nejdřív se jen ptá motoru, pak nabídne přidání účtu. */
  welcome?: 'wait' | 'add'
  login?: boolean; syncing?: boolean; loadingOlder?: boolean; sending?: boolean; problems: string[]
}
const KEY = 'mailpoint.data'

/** Logika aplikace bez závislosti na rozhraní; sdílí ji všechny platformy. */
export class Store {
  data: MailData
  ui: UI = { section: 'mail', view: 'all', selection: [], search: '', filter: 'all', everywhere: true, problems: [] }
  backend?: Backend
  /** Skutečné účty; jinak ukázková data. */
  live = false
  /** Uživatel si otevřel ukázku sám. */
  tour = false
  files = new Map<string, OutFile[]>()
  /** Původní HTML citované zprávy. Do sdíleného stavu nepatří, v případě potřeby se načte znovu. */
  quotes = new Map<string, string>()
  contacts: Contact[] = []
  /** Nastavuje rozhraní: vyčistí cizí HTML před odesláním a rozhodne o upozornění. */
  clean: (html: string) => string = () => ''
  announce?: (messages: Message[]) => void
  remind?: (title: string, text: string) => void
  private hits?: { q: string; ids: Set<string> }
  private searchTimer?: ReturnType<typeof setTimeout>
  private index?: { messages: Message[]; counts: Map<string, number> }
  private listCache?: { key: unknown[]; list: Message[] }
  private again?: boolean
  private lastFull = 0
  private remindedTo = Date.now()
  private demo?: MailData
  private rev = 0
  private saved: Doc = {}
  private pending = 0
  private epoch = 0
  private stateTimer?: ReturnType<typeof setTimeout>
  private stateQueue: Promise<void> = Promise.resolve()
  private listeners = new Set<() => void>()
  private version = 0
  private toastTimer?: ReturnType<typeof setTimeout>

  constructor(private storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    let loaded: MailData | undefined
    const raw = storage?.getItem(KEY)
    if (raw) {
      try { loaded = JSON.parse(raw); if (!Array.isArray(loaded?.messages)) throw 0 }
      catch { loaded = undefined; storage?.setItem(`${KEY}.poskozeno`, raw) }
    }
    this.data = loaded ?? makeSample()
  }

  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f) } }
  snapshot = () => this.version
  private emit() { this.version++; this.listeners.forEach(f => f()) }
  set(p: Partial<UI>) {
    const search = this.ui.search
    this.ui = { ...this.ui, ...p }
    if (this.ui.search !== search) this.lookup()
    this.emit()
  }
  /** Seznam nese jen začátek zprávy, celý text prohledá motor. */
  private lookup() {
    clearTimeout(this.searchTimer)
    const q = fold(this.ui.search).split(/\s+/).filter(x => x && !FIND.test(x)).join(' ')
    if (!this.live || !q) { this.hits = undefined; return }
    this.searchTimer = setTimeout(async () => {
      try {
        const ids = await this.backend!.call<string[]>('mail.search', { text: q })
        this.hits = { q, ids: new Set(ids) }
        this.listCache = undefined
        this.emit()
      } catch (e) { this.problem(e) }
    }, 150)
  }
  async searchServer() {
    if (!this.live || this.ui.searching) return
    this.set({ searching: true })
    try {
      const text = this.ui.search
      const r = await this.backend!.call<{ found: number; errors: string[] }>('mail.searchServer', { text: text.split(/\s+/).filter(x => !FIND.test(fold(x))).join(' ') })
      if (r.found) await this.reload()
      this.lookup()
      this.toast(r.errors[0] ?? (r.found ? `Na serveru nalezeno dalších zpráv: ${r.found}` : 'Na serveru není nic dalšího.'))
    } catch (e) { this.toast(say(e)) } finally { this.set({ searching: false }) }
  }
  change(p: Partial<MailData>) {
    const before = this.data.messages
    this.data = { ...this.data, ...p }
    if (this.live) {
      if (p.messages) this.push(before, p.messages)
      this.scheduleState()
      return this.emit()
    }
    try { this.storage?.setItem(KEY, JSON.stringify(this.data)) }
    catch { this.ui = { ...this.ui, toast: 'Data se nepodařilo uložit.' } }
    this.emit()
  }
  toast(text: string, undo?: Message[], action?: UI['action']) {
    clearTimeout(this.toastTimer)
    this.set({ toast: text, undo, action })
    this.toastTimer = setTimeout(() => this.set({ toast: undefined, undo: undefined, action: undefined }), 6000)
  }

  // Skutečná pošta

  /** Připojí motor. Bez účtů zůstane ukázka. */
  async connect(backend: Backend) {
    this.backend = backend
    this.set({ login: false, problems: [] })
    try {
      const accounts = await backend.call<Account[]>('accounts.list')
      if (accounts.length) await this.goLive(accounts)
      else { if (this.live) this.goDemo(); this.set({ welcome: this.tour ? undefined : 'add' }) }
    } catch (e) { this.problem(e); if (!this.live) this.set({ welcome: 'add' }) }
  }
  private async goLive(accounts: Account[]) {
    if (!this.live) this.demo = this.data
    const { rev, state } = await this.backend!.call<{ rev: number; state: Doc | null }>('state.get')
    const labels = this.demo?.labels ?? []
    this.rev = rev
    this.saved = state ?? {}
    this.live = true
    this.data = { accounts, messages: [], labels, rules: [], events: [], tasks: [], arrivals: 0, folders: [] }
    this.lastFull = 0
    this.tour = false
    this.set({ welcome: undefined, dialog: undefined, section: 'mail', view: 'all', selection: [], composeId: undefined, undo: undefined, search: '', filter: 'all' })
    if (state) this.adopt(state); else this.scheduleState()
    await this.reload()
    void this.sync()
  }
  private goDemo() {
    clearTimeout(this.stateTimer)
    this.live = false
    this.data = this.demo ?? makeSample()
    this.set({ view: 'all', selection: [], composeId: undefined, undo: undefined, problems: [] })
  }
  disconnect(login = false) {
    if (this.live) this.goDemo()
    this.backend = undefined
    this.set({ login })
  }
  private problem(e: unknown) {
    if (e instanceof SignedOut) return this.disconnect(true)
    this.set({ problems: [say(e)] })
  }
  /** Položky, které IMAP neumí; sdílejí se mezi zařízeními přes motor. */
  private doc(): Doc {
    const meta = new Map((this.saved.meta ?? []).map(m => [m.id, m]))
    for (const { id, folder, labelIds, pinned, snoozedUntil, returnedAt } of this.data.messages) {
      if (folder === 'drafts') continue
      if (labelIds.length || pinned || snoozedUntil || returnedAt) meta.set(id, { id, labelIds, pinned, snoozedUntil, returnedAt } as { id: string })
      else meta.delete(id)
    }
    const { labels, rules, events, tasks } = this.data
    return JSON.parse(JSON.stringify({ labels, rules, events, tasks, drafts: this.data.messages.filter(m => m.folder === 'drafts'), meta: [...meta.values()] }))
  }
  private withMeta(m: Message, meta: Doc['meta'] = []): Message {
    const x = meta.find(i => i.id === m.id) as Partial<Message> | undefined
    return { ...m, labelIds: x?.labelIds ?? [], pinned: x?.pinned ?? false, snoozedUntil: x?.snoozedUntil, returnedAt: x?.returnedAt }
  }
  private adopt(d: Doc) {
    const x = d as unknown as Pick<MailData, 'labels' | 'rules' | 'events' | 'tasks'> & { drafts?: Message[] }
    const open = this.message(this.ui.composeId)
    const drafts = (x.drafts ?? []).map(m => m.id === open?.id ? open : m)
    this.data = {
      ...this.data, labels: x.labels ?? [], rules: x.rules ?? [], events: x.events ?? [], tasks: x.tasks ?? [],
      messages: [...this.data.messages.filter(m => m.folder !== 'drafts').map(m => this.withMeta(m, d.meta)), ...drafts],
    }
    this.emit()
  }
  private scheduleState() {
    clearTimeout(this.stateTimer)
    this.stateTimer = setTimeout(() => void this.syncState(true), 500)
  }
  /** Uloží a převezme sdílený stav. Souběžné změny z jiného zařízení sloučí. */
  syncState(write = false) {
    return this.stateQueue = this.stateQueue.then(async () => {
      for (let i = 0; i < 5 && this.live; i++) {
        const mine = this.doc()
        const dirty = JSON.stringify(mine) !== JSON.stringify(this.saved)
        if (!dirty && write) return
        const r = dirty
          ? await this.backend!.call<{ rev: number; state?: Doc; conflict?: boolean }>('state.put', { rev: this.rev, state: mine })
          : await this.backend!.call<{ rev: number; state?: Doc; conflict?: boolean }>('state.get')
        if (dirty && !r.conflict) { this.rev = r.rev; this.saved = mine; return }
        if (r.rev === this.rev) return
        const theirs = r.state ?? {}
        const merged = merge(this.saved, this.doc(), theirs)
        this.rev = r.rev; this.saved = theirs
        this.adopt(merged)
      }
    }).catch(e => { if (this.live) this.problem(e) })
  }
  /** Pošle na server rozdíl oproti předchozímu stavu. */
  private push(before: Message[], after: Message[]) {
    const old = new Map(before.map(m => [m.id, m])), groups = new Map<string, string[]>()
    for (const m of after) {
      const o = old.get(m.id)
      if (!o || o === m || o.folder === 'drafts' || m.folder === 'drafts') continue
      const patch = {
        ...(o.unread !== m.unread && { unread: m.unread }), ...(o.flagged !== m.flagged && { flagged: m.flagged }),
        ...(o.folder !== m.folder && { folder: m.folder }),
      }
      const key = JSON.stringify(patch)
      if (key !== '{}') groups.set(key, [...(groups.get(key) ?? []), m.id])
    }
    for (const [patch, ids] of groups) {
      this.epoch++; this.pending++
      this.backend!.call('mail.update', { ids, ...JSON.parse(patch) })
        .then(() => { this.pending-- }, e => {
          this.pending--
          if (e instanceof SignedOut) return this.problem(e)
          this.toast(`Změna se na server neuložila: ${say(e)}`)
          void this.reload()
        })
    }
  }
  /** Načte zprávy z motoru, ale nepřepíše změny, které se právě odesílají. */
  async reload() {
    for (let i = 0; i < 40 && this.live; i++) {
      if (this.pending) { await new Promise(r => setTimeout(r, 250)); continue }
      const epoch = this.epoch
      const [list, folders] = await Promise.all([this.backend!.call<Message[]>('mail.list'), this.backend!.call<FolderInfo[]>('folders.list')])
      if (!this.live) return
      if (epoch !== this.epoch || this.pending) continue
      const meta = this.doc().meta
      const byId = new Map(meta.map(m => [m.id, m]))
      const messages = list.map(m => { const x = byId.get(m.id); return this.withMeta(m, x && [x]) })
      this.data = { ...this.data, folders: folders ?? [], messages: [...messages, ...this.data.messages.filter(m => m.folder === 'drafts')] }
      const alive = new Set(this.data.messages.map(m => m.id))
      this.set({ selection: this.ui.selection.filter(id => alive.has(id)) })
      return
    }
  }
  /** Rychlá synchronizace projde doručenou a odeslanou poštu, úplná všechny složky. */
  async sync(full = Date.now() - this.lastFull > 15 * 60_000) {
    if (!this.live) return
    if (this.ui.syncing) { this.again = true; return }
    this.set({ syncing: true })
    // Při prvním stahování ukazovat zprávy průběžně.
    const first = !this.data.messages.some(m => m.folder !== 'drafts')
    const peek = first ? setInterval(() => void this.reload().catch(() => {}), 3000) : undefined
    try {
      const r = await this.backend!.call<{ newIds: string[]; errors: { account: string; error: string }[]; changed?: boolean }>('mail.sync', { full })
      clearInterval(peek)
      if (!this.live) return
      if (full) this.lastFull = Date.now()
      await this.syncState()
      if (r.changed !== false || r.newIds.length || first) await this.reload()
      if (r.newIds.length && this.live) {
        const fresh = new Set(r.newIds)
        this.change({ messages: this.data.messages.map(m => fresh.has(m.id) ? this.applyRules(m) : m) })
        const inbox = this.data.messages.filter(m => fresh.has(m.id) && m.folder === 'inbox' && m.unread)
        if (inbox.length) this.announce?.(inbox)
      }
      this.set({ problems: r.errors.map(e => `${e.account}: ${e.error}`) })
    } catch (e) { this.problem(e) } finally {
      clearInterval(peek)
      this.set({ syncing: false })
      if (this.again) { this.again = false; void this.sync(false) }
    }
  }
  /** Složky, ze kterých jde do otevřeného seznamu doplnit starší zprávy. */
  get olderSources(): FolderInfo[] {
    const { kind, a, f } = parseView(this.ui.view)
    return (this.data.folders ?? []).filter(x => x.more && (kind === 'folder' ? x.accountId === a && x.key === f : (kind === 'all' || kind === 'unread') && x.key === 'inbox'))
  }
  async older() {
    if (this.ui.loadingOlder) return
    this.set({ loadingOlder: true })
    try {
      const r = await Promise.all(this.olderSources.map(x => this.backend!.call<{ errors: { error: string }[] }>('mail.older', { account: x.accountId, folder: x.key })))
      await this.reload()
      const bad = r.flatMap(x => x.errors)[0]
      if (bad) this.toast(bad.error)
    } catch (e) { this.toast(say(e)) } finally { this.set({ loadingOlder: false }) }
  }
  async createFolder(accountId: string, name: string) {
    await this.backend!.call('folders.create', { account: accountId, name })
    await this.reload()
  }
  async updateAccount(id: string, p: Partial<Account>) {
    if (this.live) await this.backend!.call('accounts.update', { id, ...p })
    this.change({ accounts: this.data.accounts.map(a => a.id === id ? { ...a, ...p } : a) })
  }
  async addAccount(account: object, password: string) {
    await this.backend!.call('accounts.add', { account, password })
    await this.connect(this.backend!)
  }
  async removeAccount(id: string) {
    await this.backend!.call('accounts.remove', { id })
    await this.connect(this.backend!)
  }
  private async deliver(m: Message) {
    this.set({ sending: true })
    try {
      const quote = m.quoteText ? await this.quote(m) : ''
      const text = m.quoteText ? `${m.body.trimEnd()}\n\n${m.quoteText}` : m.body
      const html = m.html === undefined ? undefined : `<div style="font-family:-apple-system,'Segoe UI',Arial,sans-serif;font-size:14px">${this.clean(m.html)}</div>${quote ? `<br><div>${textToHtml(this.quoteHead(m))}</div><blockquote style="margin:8px 0 0;padding-left:12px;border-left:2px solid #bbb">${quote}</blockquote>` : ''}`
      const join = (x = '') => splitList(x).join(', ')
      const r = await this.backend!.call<{ warning?: string }>('mail.send', {
        accountId: m.accountId, to: join(m.to), cc: join(m.cc), bcc: join(m.bcc), subject: m.subject, body: text, html, replyTo: m.replyTo, forwardOf: m.forwardOf, files: this.files.get(m.id) ?? [],
      })
      this.files.delete(m.id); this.quotes.delete(m.id)
      this.change({ messages: this.data.messages.filter(x => x.id !== m.id) })
      this.set({ composeId: this.ui.composeId === m.id ? undefined : this.ui.composeId })
      this.toast(r.warning ?? 'Odesláno')
      void this.sync(false)
    } catch (e) {
      if (e instanceof SignedOut) this.problem(e)
      else this.toast(say(e))
    } finally { this.set({ sending: false }) }
  }
  private quoteHead(m: Message) { return (m.quoteText ?? '').split('\n\n')[0] }
  /** HTML citace; když původní zpráva už není, poslouží uložený text. */
  async quote(m: Message): Promise<string> {
    const ready = this.quotes.get(m.id)
    if (ready !== undefined) return ready
    const source = m.replyTo ?? m.forwardOf
    let html = ''
    if (this.live && source) {
      const b = await this.backend!.call<{ text: string; html: string | null }>('mail.body', { id: source }).catch(() => undefined)
      if (b) html = b.html ? this.clean(b.html) : textToHtml(b.text)
    }
    if (!html) html = textToHtml((m.quoteText ?? '').split('\n\n').slice(1).join('\n\n').replace(/^> ?/gm, ''))
    this.quotes.set(m.id, html)
    return html
  }

  openTour() { this.tour = true; this.set({ welcome: undefined }) }
  reset() { this.set({ view: 'all', selection: [], undo: undefined, composeId: undefined }); this.change(makeSample()) }

  // Dotazy
  message(id?: string) { return this.data.messages.find(m => m.id === id) }
  account(id: string) { return this.data.accounts.find(a => a.id === id) }
  label(id: string) { return this.data.labels.find(l => l.id === id) }
  get current() { return this.ui.selection.length === 1 ? this.message(this.ui.selection[0]) : undefined }

  belongs(m: Message, view: View): boolean {
    const live = m.folder !== 'trash' && m.folder !== 'spam'
    const inbox = m.folder === 'inbox' && !m.snoozedUntil
    if (view === 'all') return inbox
    if (view === 'unread') return inbox && m.unread
    if (view === 'flagged') return live && m.flagged
    if (view === 'snoozed') return live && !!m.snoozedUntil
    const { kind, a, f } = parseView(view)
    if (kind === 'folder') return m.accountId === a && m.folder === f && (f !== 'inbox' || inbox)
    return live && m.labelIds.includes(a)
  }

  get visible(): Message[] {
    const { view, filter, selection, search, everywhere } = this.ui
    const key = [this.data.messages, this.data.labels, view, filter, selection, search, everywhere, this.hits]
    if (this.listCache?.key.every((x, i) => x === key[i])) return this.listCache.list
    const picked = new Set(selection), all = everywhere && !!search.trim()
    const list = this.data.messages.filter(m => {
      const chosen = picked.has(m.id)
      // Právě čtená zpráva nesmí zmizet z výběru Nepřečtené.
      if (!this.belongs(m, view) && !(all && m.folder !== 'trash' && m.folder !== 'spam') && !(view === 'unread' && chosen && this.belongs(m, 'all'))) return false
      if (filter === 'unread' && !m.unread && !chosen) return false
      if (filter === 'flagged' && !m.flagged) return false
      if (filter === 'attachments' && !m.attachments.length) return false
      return this.matches(m, search)
    }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.returnedAt ?? b.date) - (a.returnedAt ?? a.date))
    this.listCache = { key, list }
    return list
  }

  count(view: View) {
    if (this.index?.messages !== this.data.messages) this.index = { messages: this.data.messages, counts: new Map() }
    let n = this.index.counts.get(view)
    if (n === undefined) {
      const every = view === 'flagged' || view === 'snoozed' || view.endsWith(':drafts')
      n = 0
      for (const m of this.data.messages) if ((every || m.unread) && this.belongs(m, view)) n++
      this.index.counts.set(view, n)
    }
    return n
  }

  folderTitle(accountId: string, key: Folder) {
    return FOLDERS[key as Role] ?? this.data.folders?.find(x => x.accountId === accountId && x.key === key)?.title ?? key.replace(/^x:/, '')
  }
  /** Kam jde zprávy přesunout; vlastní složky jen v rámci jednoho účtu. */
  targets(ids: string[]): { key: Folder; title: string }[] {
    const accounts = new Set(ids.map(id => this.message(id)?.accountId)), only = [...accounts][0]
    const own = accounts.size === 1 ? (this.data.folders ?? []).filter(x => x.accountId === only && x.key.startsWith('x:')) : []
    return [...(['inbox', 'archive', 'spam', 'trash'] as const).map(key => ({ key, title: FOLDERS[key] })), ...own.map(x => ({ key: x.key, title: x.title }))]
  }
  title(view = this.ui.view) {
    const fixed: Record<string, string> = { all: 'Vše doručené', unread: 'Nepřečtené', flagged: 'S příznakem', snoozed: 'Odložené' }
    const { kind, a, f } = parseView(view)
    return fixed[view] ?? (kind === 'folder' ? this.folderTitle(a, f) : this.label(a)?.name ?? 'Štítek')
  }

  /** Umí od:, predmet:, stitek:, je:neprectene, je:priznak a ma:priloha. */
  matches(m: Message, query: string) {
    if (!query.trim()) return true
    const hit = this.hits?.q === fold(query).split(/\s+/).filter(x => x && !FIND.test(x)).join(' ') && this.hits.ids.has(m.id)
    const all = fold([m.fromName, m.fromAddress, m.to, m.subject, m.body].join(' '))
    return fold(query).split(/\s+/).filter(Boolean).every(token => {
      const i = token.indexOf(':'), value = token.slice(i + 1)
      switch (i > 0 ? token.slice(0, i) : '') {
        case 'od': return fold(`${m.fromName} ${m.fromAddress}`).includes(value)
        case 'predmet': return fold(m.subject).includes(value)
        case 'stitek': return m.labelIds.some(l => fold(this.label(l)?.name ?? '').includes(value))
        case 'je': if (value === 'neprectene') return m.unread; if (value === 'priznak') return m.flagged; break
        case 'ma': if (value === 'priloha') return m.attachments.length > 0; break
      }
      return hit || all.includes(token)
    })
  }

  // Akce
  update(ids: string[], f: (m: Message) => Partial<Message>) {
    const set = new Set(ids)
    this.change({ messages: this.data.messages.map(m => set.has(m.id) ? { ...m, ...f(m) } : m) })
  }
  select(id: string, extend = false) {
    const s = this.ui.selection
    if (extend) return this.set({ selection: s.includes(id) ? s.filter(x => x !== id) : [...s, id] })
    this.set({ selection: [id] })
    if (this.message(id)?.unread) this.update([id], () => ({ unread: false }))
  }
  step(delta: number) {
    const list = this.visible
    if (!list.length) return
    const i = list.findIndex(m => this.ui.selection.includes(m.id))
    this.select(list[i < 0 ? 0 : Math.min(Math.max(i + delta, 0), list.length - 1)].id)
  }
  private remove(ids: string[], text: string, f: (m: Message) => Partial<Message>, advance = true) {
    if (!ids.length) return
    const list = this.visible, gone = new Set(ids)
    const last = list.reduce((at, m, i) => gone.has(m.id) ? i : at, -1)
    const free = (m: Message) => !gone.has(m.id)
    const next = last < 0 ? undefined : list.slice(last + 1).find(free) ?? list.slice(0, last).reverse().find(free)
    const before = this.data.messages.filter(m => gone.has(m.id))
    this.update(ids, f)
    if (this.ui.selection.some(x => gone.has(x))) {
      if (next && advance) this.select(next.id)
      else this.set({ selection: [] })
    }
    this.toast(text, before)
  }
  undo() {
    const old = this.ui.undo
    if (!old) return
    const present = new Set(this.data.messages.map(m => m.id))
    this.change({ messages: [...this.data.messages.map(m => old.find(o => o.id === m.id) ?? m), ...old.filter(o => !present.has(o.id))] })
    this.set({ undo: undefined, toast: undefined })
  }
  move(ids: string[], folder: Folder, advance = true) {
    const can = ids.filter(id => { const m = this.message(id); return m && m.folder !== 'drafts' && m.folder !== folder })
    if (!can.length) return
    this.remove(can, `Přesunuto: ${this.folderTitle(this.message(can[0])!.accountId, folder)}`, () => ({ folder, snoozedUntil: undefined }), advance)
  }
  trash(ids: string[], advance = true): void {
    const all = ids.flatMap(id => this.message(id) ?? [])
    const drafts = this.live ? all.filter(m => m.folder === 'drafts') : []
    if (drafts.length) return this.discard(drafts.map(m => m.id))
    const dead = all.filter(m => m.folder === 'trash')
    if (dead.length) return this.purge(dead.map(m => m.id))
    if (!this.live) return this.remove(ids, `Přesunuto: ${FOLDERS.trash}`, () => ({ folder: 'trash', snoozedUntil: undefined }), advance)
    this.move(ids, 'trash', advance)
  }
  /** Nevratné smazání, vždy až po potvrzení. */
  purge(ids: string[], title = ids.length === 1 ? 'Trvale smazat zprávu?' : `Trvale smazat zprávy (${ids.length})?`) {
    if (!ids.length) return
    this.set({ ask: { title, label: 'Trvale smazat', text: 'Zprávy se odstraní i ze serveru. Tuto akci nejde vrátit.', run: () => {
      const gone = new Set(ids), before = this.data.messages.filter(m => gone.has(m.id))
      const drop = () => { this.set({ selection: [], undo: undefined }); this.data = { ...this.data, messages: this.data.messages.filter(m => !gone.has(m.id)) }; this.change({}) }
      if (!this.live) return drop()
      this.epoch++; this.pending++
      drop()
      this.backend!.call('mail.purge', { ids }).then(() => { this.pending--; this.toast(`Trvale smazáno: ${ids.length}`) }, e => {
        this.pending--
        this.data = { ...this.data, messages: [...this.data.messages, ...before] }
        this.toast(`Smazání se nepovedlo: ${say(e)}`)
        void this.reload()
      })
    } } })
  }
  emptyFolder(accountId: string, folder: 'trash' | 'spam') {
    this.purge(this.data.messages.filter(m => m.accountId === accountId && m.folder === folder).map(m => m.id), folder === 'trash' ? 'Vysypat koš?' : 'Smazat nevyžádanou poštu?')
  }
  snooze(ids: string[], until: number, advance = true) {
    this.remove(ids, `Odloženo do ${fmtDateTime(until)}`, () => ({ snoozedUntil: until }), advance)
  }
  wake(now = Date.now()) {
    const ids = this.data.messages.filter(m => m.snoozedUntil && m.snoozedUntil <= now).map(m => m.id)
    if (!ids.length) return
    this.update(ids, m => ({ returnedAt: m.snoozedUntil, snoozedUntil: undefined, unread: true }))
    this.toast(ids.length === 1 ? 'Vrátila se odložená zpráva' : `Vrátily se odložené zprávy: ${ids.length}`)
  }
  /** Upozorní na události a úkoly, jejichž čas nastal od poslední kontroly. */
  checkReminders(now = Date.now()) {
    const from = this.remindedTo
    if (now <= from) return
    this.remindedTo = now
    const week = 7 * 86_400_000
    for (const e of occurrences(this.data.events.filter(e => e.remind !== undefined), from, now + week + 1)) {
      const at = e.start - e.remind! * 60_000
      if (at > from && at <= now) this.remind?.(e.title, e.allDay ? new Date(e.start).toLocaleDateString('cs-CZ') : fmtDateTime(e.start))
    }
    for (const t of this.data.tasks) if (!t.done && t.due && t.due > from && t.due <= now) this.remind?.(`Úkol: ${t.title}`, 'Termín právě vypršel.')
  }
  toggle(ids: string[], key: 'pinned' | 'flagged' | 'unread') {
    const on = !ids.every(id => this.message(id)?.[key])
    this.update(ids, () => ({ [key]: on }))
  }
  toggleLabel(label: string, ids: string[]) {
    const has = ids.every(id => this.message(id)?.labelIds.includes(label))
    this.update(ids, m => ({ labelIds: has ? m.labelIds.filter(l => l !== label) : [...new Set([...m.labelIds, label])] }))
  }
  deleteLabel(id: string) {
    this.change({
      labels: this.data.labels.filter(l => l.id !== id),
      messages: this.data.messages.map(m => ({ ...m, labelIds: m.labelIds.filter(l => l !== id) })),
      rules: this.data.rules.map(r => r.labelId === id ? { ...r, labelId: undefined } : r),
    })
    if (this.ui.view === `label:${id}`) this.set({ view: 'all', selection: [] })
  }

  // Pravidla a příjem
  applyRules(m: Message, rules: Rule[] = this.data.rules): Message {
    let out = m
    for (const r of rules) {
      if (!r.enabled || !r.contains.trim()) continue
      const text = r.field === 'sender' ? `${m.fromName} ${m.fromAddress}` : m[r.field]
      if (!fold(text).includes(fold(r.contains.trim()))) continue
      out = {
        ...out,
        labelIds: r.labelId && !out.labelIds.includes(r.labelId) ? [...out.labelIds, r.labelId] : out.labelIds,
        folder: this.ruleTarget(r, m) ?? out.folder, unread: r.markRead ? false : out.unread, flagged: r.flag || out.flagged,
      }
    }
    return out
  }
  private ruleTarget(r: Rule, m: Message) {
    const [account, ...key] = r.moveTo?.split('|') ?? []
    if (!key.length) return r.moveTo
    const folder = key.join('|')
    return account === m.accountId && this.data.folders?.some(x => x.accountId === account && x.key === folder) ? folder : undefined
  }
  applyRulesToInbox() {
    let changed = 0
    const messages = this.data.messages.map(m => {
      if (m.folder !== 'inbox') return m
      const n = this.applyRules(m)
      if (JSON.stringify(n) === JSON.stringify(m)) return m
      changed++; return n
    })
    this.change({ messages })
    this.toast(`Pravidla upravila zpráv: ${changed}`)
  }
  refresh() {
    this.wake()
    if (this.live) return void this.sync(true)
    const m = this.applyRules(arrival(this.data.arrivals))
    this.change({ messages: [...this.data.messages, m], arrivals: this.data.arrivals + 1 })
    this.toast(`Nová ukázková zpráva: ${m.subject}`)
  }

  // Psaní
  newDraft(d: Partial<Message> = {}) {
    const { kind, a } = parseView(this.ui.view)
    const accountId = d.accountId ?? (kind === 'folder' ? a : this.data.accounts[0].id), account = this.account(accountId)
    const sign = signatureHtml(account?.signature)
    const m: Message = {
      id: uid(), folder: 'drafts', fromName: account?.fullName ?? ME, fromAddress: account?.address ?? '',
      to: '', cc: '', subject: '', date: Date.now(), unread: false, flagged: false, pinned: false, labelIds: [], attachments: [], ...d, accountId,
      html: `${d.body ? textToHtml(d.body) : '<div><br></div>'}${sign && `<div><br></div>${sign}`}`,
      body: `${d.body ?? ''}${sign && `\n\n${account!.signature!.trim()}`}`,
    }
    this.closeCompose()
    this.change({ messages: [...this.data.messages, m] })
    this.set({ composeId: m.id })
    if (this.live) this.backend!.call<Contact[]>('contacts.list').then(c => { this.contacts = c ?? [] }, () => {})
    else this.contacts = [...new Map(this.data.messages.filter(x => x.folder === 'inbox').map(x => [x.fromAddress, { address: x.fromAddress, name: x.fromName }])).values()]
  }
  /** Seznam nese jen začátek textu, do citace je potřeba celý. */
  respond(kind: 'reply' | 'all' | 'forward', m: Message, text = '') {
    if (!this.live) return this.write(kind, m, text)
    this.backend!.call<{ text: string; html: string | null }>('mail.body', { id: m.id }).then(b => {
      this.write(kind, { ...m, body: b.text }, text)
      if (this.ui.composeId) this.quotes.set(this.ui.composeId, b.html ? this.clean(b.html) : textToHtml(b.text))
    }, e => this.toast(say(e)))
  }
  private write(kind: 'reply' | 'all' | 'forward', m: Message, text: string) {
    const own = this.data.accounts.map(a => a.address.toLowerCase())
    const prefix = kind === 'forward' ? 'Fwd:' : 'Re:'
    const subject = m.subject.toLowerCase().startsWith(prefix.toLowerCase()) ? m.subject : `${prefix} ${m.subject}`
    // Koncepty se ukládají při psaní, dlouhá citace by je zbytečně zdržovala.
    const body = m.body.slice(0, 50_000)
    if (kind === 'forward') return this.newDraft({
      accountId: m.accountId, subject, attachments: m.attachments, forwardOf: m.id, body: text,
      quoteText: `---------- Přeposlaná zpráva ----------\nOd: ${m.fromName} <${m.fromAddress}>\nDatum: ${fmtDateTime(m.date)}\nPředmět: ${m.subject}\nKomu: ${m.to}\n\n${body}`,
    })
    // U vlastní odeslané zprávy odpovídáme původnímu příjemci.
    const primary = own.includes(m.fromAddress.toLowerCase()) ? splitList(m.to) : [m.fromAddress]
    const rest = kind === 'reply' ? [] : [...splitList(m.to), ...splitList(m.cc)].filter(x => !own.includes(x.toLowerCase()) && !primary.includes(x))
    this.newDraft({
      accountId: m.accountId, replyTo: m.id, subject, to: primary.join(', '), cc: [...new Set(rest)].join(', '), body: text,
      quoteText: `${fmtDateTime(m.date)}, ${m.fromName} <${m.fromAddress}>:\n\n${body.split('\n').map(l => `> ${l}`).join('\n')}`,
    })
  }
  /** Odkaz mailto: ze systému nebo ze zprávy. */
  mailto(url: string) {
    const m = url.match(/^mailto:([^?]*)(?:\?(.*))?$/i)
    if (!m || !this.data.accounts.length) return
    const text = (x: string) => { try { return decodeURIComponent(x) } catch { return x } }
    const q = new Map((m[2] ?? '').split('&').map(x => { const [k, ...v] = x.split('='); return [k.toLowerCase(), text(v.join('='))] }))
    this.set({ section: 'mail' })
    this.newDraft({ to: [text(m[1]), q.get('to')].filter(Boolean).join(', '), cc: q.get('cc') ?? '', bcc: q.get('bcc') ?? '', subject: q.get('subject') ?? '', body: q.get('body') ?? '' })
  }
  setSender(id: string, accountId: string) {
    const a = this.account(accountId)!, m = this.message(id)!, old = this.account(m.accountId)?.signature?.trim()
    this.update([id], () => ({
      accountId, fromAddress: a.address, fromName: a.fullName ?? m.fromName,
      // Podpis se vymění, jen když ho uživatel nepřepsal.
      ...(m.html && old && m.html.includes(signatureHtml(old)) ? { html: m.html.replace(signatureHtml(old), signatureHtml(a.signature)), body: m.body.replace(old, a.signature?.trim() ?? '') }
        : m.html && !old && a.signature?.trim() ? { html: `${m.html}<div><br></div>${signatureHtml(a.signature)}`, body: `${m.body}\n\n${a.signature.trim()}` } : {}),
    }))
  }
  discard(ids: string | string[]): void {
    const list = [ids].flat()
    if (!this.live) return this.trash(list)
    const before = this.data.messages.filter(m => list.includes(m.id))
    this.set({ composeId: list.includes(this.ui.composeId ?? '') ? undefined : this.ui.composeId, selection: [] })
    this.change({ messages: this.data.messages.filter(m => !list.includes(m.id)) })
    this.toast(list.length === 1 ? 'Koncept zahozen' : `Zahozené koncepty: ${list.length}`, before)
  }
  closeCompose() {
    const m = this.message(this.ui.composeId)
    this.set({ composeId: undefined })
    const sign = this.account(m?.accountId ?? '')?.signature?.trim() ?? ''
    if (m?.folder === 'drafts' && !m.to && !m.cc && !m.bcc && !m.subject && [sign, ''].includes(m.body.trim()) && !m.html?.includes('<img') && !this.files.get(m.id)?.length)
      this.change({ messages: this.data.messages.filter(x => x.id !== m.id) })
  }
  /** V ukázce se zpráva jen přesune do Odeslaných, nikam neodchází. */
  send(id: string, sure = false) {
    const m = this.message(id)
    if (!m || !recipientsOk(m)) return false
    const doubt = !m.subject.trim() ? 'Zpráva nemá předmět.' : /přílo[hz]|attach/i.test(m.body) && !this.files.get(id)?.length && !(m.forwardOf && m.attachments.length) ? 'V textu píšeš o příloze, ale žádná není přidaná.' : ''
    if (doubt && !sure) { this.set({ ask: { title: 'Odeslat i tak?', text: doubt, label: 'Odeslat', run: () => this.send(id, true) } }); return true }
    if (this.live) { if (!this.ui.sending) void this.deliver(m); return true }
    this.update([id], () => ({ folder: 'sent', date: Date.now() }))
    if (this.ui.composeId === id) this.set({ composeId: undefined })
    this.toast('Uloženo do Odeslaných. V ukázkovém režimu se nic neodeslalo.')
    return true
  }

  // Kalendář a úkoly
  importEvents(events: CalendarEvent[]) {
    const ids = new Set(events.map(e => e.id))
    this.change({ events: [...this.data.events.filter(e => !ids.has(e.id)), ...events] })
  }
  newEvent(day = Date.now(), m?: Message) {
    const d = new Date(day); d.setHours(Math.min(new Date().getHours() + 1, 22), 0, 0, 0)
    this.set({ event: { id: uid(), title: m?.subject ?? '', start: d.getTime(), end: d.getTime() + 3_600_000, notes: m ? `Ze zprávy od: ${m.fromName}` : '', color: '#2bb3a3', messageId: m?.id, remind: 15 } })
  }
  saveEvent(e: CalendarEvent) {
    this.change({ events: [...this.data.events.filter(x => x.id !== e.id), e] })
    this.set({ event: undefined })
  }
  addTask(title: string, due?: number, messageId?: string) {
    this.change({ tasks: [...this.data.tasks, { id: uid(), title, due, done: false, messageId }] })
    if (messageId) this.toast('Úkol vytvořen')
  }
  open(id: string) {
    const m = this.message(id)
    if (!m) return this.toast('Původní zpráva už neexistuje.')
    this.set({ section: 'mail', search: '', filter: 'all', view: m.snoozedUntil ? 'snoozed' : `folder:${m.accountId}:${m.folder}`, event: undefined })
    this.select(id)
  }
}
