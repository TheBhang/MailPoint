import { LOCALE } from './lang'
import { arrival, makeSample, ME } from './sample'
import { SignedOut, type Backend, type Fresh } from './backend'
import { merge, type Doc } from './merge'
import { apply, collect, emptyShare, first, join, prune, type Cloud, type Share } from './share'
import { occurrences, parseIcs, inviteIcs, parseInvite, replyIcs, restart, type Answer, type Invite } from './calendar'
import { bare, mergePeople } from './contacts'
import { AWAY, awayFits, base64, batches, splitMail, type Away } from './extra'
import { syncRemote, type Host as DavHost } from './dav'
import { fillTemplate, TEMPLATES } from './assistant'
import { htmlToText, signatureHtml, textToHtml } from './html'
import { FONTS, OPTIONS, type Options } from './options'
import type { Account, CalendarEvent, Contact, Filter, Guest, Folder, FolderInfo, MailData, Message, OutFile, Person, Remote, Role, Rule, RuleField, Signature, Task, Template, View, Watch, CryptKey, Opened } from './types'
import { FOLDERS, uid } from './types'

export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const fmtDateTime = (t: number) =>
  new Date(t).toLocaleString(LOCALE, { day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
export const splitList = (s: string) => s.split(/[,;]/).map(x => x.trim()).filter(Boolean)
export const parseView = (view: View) => { const [kind, a = '', ...f] = view.split(':'); return { kind, a, f: f.join(':') } }
/** Předmět bez Re: a Fwd:, aby šly porovnat zpráva a odpověď. */
const topic = (s: string) => fold(s).replace(/^((re|fwd?|odp|aw)\s*(\[\d+\])?:\s*)+/, '').trim()
const say = (e: unknown) => e instanceof Error ? e.message : String(e)
export const FIND = /^-?(od|komu|predmet|stitek|je|ma|po|pred|from|to|subject|label|is|has|after|before):/
/** Datum z hledání: 24.12.2026, 24.12. nebo 2026-12-24. */
export function findDate(s: string, now = new Date()): number | undefined {
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), cz = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/)
  const [y, m, d] = iso ? iso.slice(1).map(Number) : cz ? [Number(cz[3] ?? now.getFullYear()), Number(cz[2]), Number(cz[1])] : []
  if (!y) return
  const t = new Date(y, m - 1, d)
  // Datum bez roku, které letos ještě nebylo, znamená loňské.
  if (cz && !cz[3] && t > now) t.setFullYear(y - 1)
  return t.getMonth() === m - 1 && t.getDate() === d ? t.getTime() : undefined
}
/** Co hosty zajímá; barva nebo upozornění nejsou důvod psát jim znovu. */
const facts = (x?: CalendarEvent) => x && JSON.stringify([x.title, x.start, x.end, x.place, x.notes, x.allDay, x.repeat, x.every, x.days, x.nth, x.count, x.until, x.skip])
export const validRecipients = (s: string) => {
  const list = splitList(s)
  return list.length > 0 && list.every(a => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? a))
}

/** Stačí kterékoli z polí Komu, Kopie a Skrytá kopie, ale všechna vyplněná musí být platná. */
export const recipientsOk = (m: Message) => { const all = [m.to, m.cc, m.bcc ?? ''].filter(x => x.trim()); return all.length > 0 && all.every(validRecipients) }

/** Vše kromě seznamu příkazů jsou stránky nastavení. */
export type Dialog = 'commands' | 'settings' | 'look' | 'accounts' | 'signatures' | 'templates' | 'words' | 'read' | 'write' | 'notify' | 'calendar' | 'sync' | 'rules' | 'labels' | 'keys' | 'backup' | 'extras' | 'about'
export interface UI {
  section: 'mail' | 'calendar' | 'tasks' | 'contacts'
  view: View; selection: string[]; search: string; filter: Filter
  composeId?: string; event?: CalendarEvent; person?: Person; dialog?: Dialog
  toast?: string; undo?: Message[]; action?: { label: string; run: () => void }
  /** Potvrzení před krokem, který nejde vrátit. */
  ask?: { title: string; text: string; label: string; run: () => void; cancel?: () => void; calm?: boolean }
  /** Synchronizace nastavení mezi počítači. */
  share?: { account: string; busy?: boolean; at?: number; error?: string }
  davSyncing?: boolean; davProblems?: string[]; fresh?: Fresh; updating?: boolean; davAt?: number; occurrence?: number
  /** Zprávy čekající na výběr cílové složky. */
  moving?: string[]
  /** Hledat ve všech složkách, ne jen v otevřené. */
  everywhere: boolean; searching?: boolean
  /** Aplikace bez účtu: nejdřív se jen ptá motoru, pak nabídne přidání účtu. */
  welcome?: 'wait' | 'add'
  login?: boolean; syncing?: boolean; loadingOlder?: boolean; sending?: boolean; problems: string[]; locked?: string[]; later?: string[]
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
  keys: CryptKey[] = []
  /** Rozbalené šifrované zprávy jsou jen v paměti, na disk se neukládají. */
  opened = new Map<string, Opened | null>()
  /** Nastavuje rozhraní: vyčistí cizí HTML před odesláním a rozhodne o upozornění. */
  clean: (html: string) => string = () => ''
  /** Rozhraní zapne zdržení před odesláním a trvalé uložení příloh. */
  hold = false
  vault?: { put(id: string, files: OutFile[]): Promise<void>; all(): Promise<[string, OutFile[]][]> }
  /** Vymění podpis v rozepsaném textu; `only` ho nechá být, když ho uživatel upravil. */
  swap: (html: string, sign: string, only?: string) => string = (h, sign, only) => only && h.includes(only) ? h.replace(only, sign) : h + sign
  announce?: (messages: Message[]) => void
  remind?: (title: string, text: string) => void
  /** Id konceptu, když tahle instance běží v samostatném okně psaní. Neodesílá, jen předává hlavnímu oknu. */
  solo?: string
  /** Koncepty otevřené ve vlastních oknech; hlavní okno je zatím neodesílá. */
  windows = new Set<string>()
  /** Odesílat jde až po načtení uložených příloh. */
  private filesReady = false
  private fileJob: Promise<unknown> = Promise.resolve()
  private hits?: { q: string; ids: Set<string> }
  private searchTimer?: ReturnType<typeof setTimeout>
  private index?: { messages: Message[]; watches?: Watch[]; counts: Map<string, number> }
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
  private readTimer?: ReturnType<typeof setTimeout>
  private outTimer?: ReturnType<typeof setTimeout>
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
      const r = await this.backend!.call<{ found: number; errors: string[] }>('mail.searchServer', { text: text.split(/\s+/).filter(x => !FIND.test(fold(x)) && !/^-./.test(x)).join(' ') })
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
      this.scheduleState(); this.soonShare()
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
    this.upgradeSignatures()
    await this.restoreFiles()
    const start = this.opt('start')
    if (start === 'unread') this.set({ view: 'unread' }); else if (start !== 'all') this.set({ section: start })
    await this.reload()
    await this.loadShare()
    this.set({ locked: await this.backend!.call<string[]>('accounts.locked').catch(() => []) ?? [] })
    this.outbox()
    void this.sync()
  }
  /** Okno psaní zná jen účty, koncepty a nastavení, celou poštu nenačítá. */
  async connectDraft(backend: Backend, id: string) {
    this.backend = backend; this.solo = id
    const [accounts, { rev, state }] = await Promise.all([backend.call<Account[]>('accounts.list'), backend.call<{ rev: number; state: Doc | null }>('state.get')])
    this.rev = rev; this.saved = state ?? {}; this.live = true
    this.data = { accounts, messages: [], labels: [], rules: [], events: [], tasks: [], arrivals: 0, folders: [] }
    this.adopt(this.saved)
    await this.loadFiles(id)
    this.set({ welcome: undefined, composeId: id })
    this.contacts = await backend.call<Contact[]>('contacts.list').catch(() => []) ?? []
  }
  /** Nastavení patří do hlavního okna. */
  openPage(page: Dialog) { if (this.solo) this.backend!.showMain!(page); else this.set({ dialog: page }) }
  /** Uloží koncept i s přílohami a řekne, jestli se to povedlo. */
  async flush(id: string) {
    clearTimeout(this.stateTimer)
    await this.fileJob
    await this.syncState(true)
    return JSON.stringify(this.saved.drafts?.find(m => m.id === id)) === JSON.stringify(this.message(id))
  }
  /** Otevře koncept v samostatném okně; kde to nejde, uvnitř aplikace. */
  compose(id: string) {
    const open = this.live && !this.solo && this.opt('ownWindow') ? this.backend?.openDraft : undefined
    if (!open) return this.set({ composeId: id })
    if (this.windows.has(id)) return void open(id).catch(e => this.toast(say(e)))
    this.windows.add(id)
    this.set({ composeId: undefined })
    void this.flush(id).then(ok => { if (!ok) throw 0; return open(id) }).catch(() => { this.windows.delete(id); this.set({ composeId: id }) })
  }
  /** Okno psaní se zavřelo a jeho změny jsou uložené. */
  async draftClosed(id: string) {
    await this.syncState()
    await this.loadFiles(id)
    this.windows.delete(id)
    if (this.message(id)?.sendAt) this.sendToast(id)
    this.outbox()
  }
  /** Zavře okno psaní. Prázdný koncept zahodí. */
  async leave() {
    const id = this.solo!
    this.closeCompose()
    if (await this.flush(id)) this.backend!.closeDraft!()
    else { this.set({ composeId: id }); this.toast('Koncept se nepodařilo uložit.') }
  }
  private async loadFiles(id: string) {
    const saved = await this.vault?.all().catch(() => []) ?? [], mine = saved.find(x => x[0] === id)
    if (mine) this.files.set(id, mine[1]); else this.files.delete(id)
  }
  /** Nic se neodesílá ani nepíše, takže se aplikace může ukončit. */
  /** Zjistí novou verzi. Samo se ptá nejvýš jednou denně a chybu tehdy nehlásí. */
  async checkUpdate(asked = false) {
    if (!this.backend?.newVersion || this.solo) return
    const last = Number(localStorage.getItem('mailpoint.updateCheck') ?? 0)
    if (!asked && (!this.opt('updates') || Date.now() - last < 86_400_000 && last <= Date.now())) return
    try {
      const fresh = await this.backend.newVersion() ?? undefined
      localStorage.setItem('mailpoint.updateCheck', String(fresh ? 0 : Date.now())); this.set({ fresh })
      if (asked && !fresh) this.toast('Máš nejnovější verzi.')
    } catch (e) { if (asked) this.toast(say(e)); else localStorage.setItem('mailpoint.updateCheck', String(Date.now())) }
  }
  askUpdate() {
    const f = this.ui.fresh
    if (f) this.set({ ask: { title: `Nainstalovat MailPoint ${f.version}?`, text: `${f.notes ? `${f.notes}\n\n` : ''}Aplikace se stáhne, zavře a sama znovu otevře. Pošta i nastavení zůstanou.`, label: 'Nainstalovat', calm: true, run: () => void this.upgrade() } })
  }
  private async upgrade() {
    if (!this.idle) return this.toast('Nejdřív zavři okna s rozepsanou zprávou a počkej, až odejde pošta.')
    this.set({ updating: true })
    try { if (this.live) await this.syncState(true); await this.backend!.update!() } catch (e) { this.toast(say(e)) } finally { this.set({ updating: false }) }
  }
  get idle() { return !this.windows.size && !this.ui.sending && !this.pending && !this.data.messages.some(m => m.folder === 'drafts' && m.sendAt && m.sendAt < Date.now() + 60_000) }
  private goDemo() {
    clearTimeout(this.stateTimer)
    this.live = false
    this.data = this.demo ?? makeSample()
    this.set({ view: 'all', selection: [], composeId: undefined, undo: undefined, problems: [] })
  }
  disconnect(login = false) {
    if (this.live) this.goDemo()
    this.backend = undefined; this.share = undefined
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
    const { labels, rules, events, tasks, signatures, templates, options, people, watches, remotes, links } = this.data
    return JSON.parse(JSON.stringify({ labels, rules, events, tasks, signatures, templates, options, people, watches, remotes, links, drafts: this.data.messages.filter(m => m.folder === 'drafts'), meta: [...meta.values()] }))
  }
  private withMeta(m: Message, meta: Doc['meta'] = []): Message {
    const x = meta.find(i => i.id === m.id) as Partial<Message> | undefined
    return { ...m, labelIds: x?.labelIds ?? [], pinned: x?.pinned ?? false, snoozedUntil: x?.snoozedUntil, returnedAt: x?.returnedAt }
  }
  private adopt(d: Doc) {
    const x = d as unknown as Pick<MailData, 'labels' | 'rules' | 'events' | 'tasks' | 'signatures' | 'templates' | 'options' | 'people' | 'watches' | 'remotes' | 'links'> & { drafts?: Message[] }
    const open = this.message(this.ui.composeId)
    const drafts = (x.drafts ?? []).map(m => m.id === open?.id ? open : m)
    this.data = {
      ...this.data, labels: x.labels ?? [], rules: x.rules ?? [], events: x.events ?? [], tasks: x.tasks ?? [], signatures: x.signatures, templates: x.templates, options: x.options, people: x.people, watches: x.watches, remotes: x.remotes, links: x.links,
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
      if (full) void this.syncDav()
      if (!r.newIds.length) void this.syncShare()
      if (r.changed !== false || r.newIds.length || first) await this.reload()
      if (r.newIds.length && this.live) {
        const fresh = new Set(r.newIds)
        this.change({ messages: this.data.messages.map(m => fresh.has(m.id) ? this.applyRules(m) : m) })
        void this.syncShare(); void this.awayReply(r.newIds)
        const inbox = this.data.messages.filter(m => fresh.has(m.id) && m.folder === 'inbox' && m.unread)
        if (inbox.length) this.announce?.(inbox)
        if (this.data.events.some(e => e.guests)) for (const m of inbox) void this.inviteText(m).then(t => { const i = t && parseInvite(t); if (i) this.guestAnswered(m, i) }, () => {})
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
  /** Doplní chybějící heslo účtu, který už tu je. */
  async unlock(id: string, password: string) {
    await this.backend!.call('accounts.password', { id, password })
    this.set({ locked: this.ui.locked?.filter(x => x !== id), problems: [] })
    void this.sync(true)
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
    // Synchronizace s heslem tohoto účtu by bez něj nešla.
    if (this.data.remotes?.length) for (const d of await this.backend!.call<{ id: string; account?: string }[]>('dav.list')) if (d.account === id) await this.removeDav(d.id, true)
    await this.backend!.call('accounts.remove', { id })
    await this.connect(this.backend!)
  }
  private async deliver(m: Message) {
    this.set({ sending: true })
    try {
      if (this.opt('crypt')) await this.loadKeys()
      const way = this.cryptWay(m)
      // Nikdy neposlat nezašifrované to, co mělo být šifrované.
      if (way?.problem) throw new Error(way.problem)
      const quote = m.quoteText ? await this.quote(m) : ''
      const text = m.quoteText ? `${m.body.trimEnd()}\n\n${m.quoteText}` : m.body
      const html = m.html === undefined ? undefined : `<div style="font-family:${FONTS[this.opt('font')]?.css ?? FONTS.system.css};font-size:${this.opt('fontSize')}px">${this.clean(m.html)}</div>${quote ? `<br><div>${textToHtml(this.quoteHead(m))}</div><blockquote style="margin:8px 0 0;padding-left:12px;border-left:2px solid #bbb">${quote}</blockquote>` : ''}`
      const join = (x = '') => splitList(x).join(', '), own = this.account(m.accountId)?.address
      const bcc = join(m.bcc) + (this.opt('bccSelf') && own ? `${m.bcc?.trim() ? ', ' : ''}${own}` : '')
      const r = await this.backend!.call<{ warning?: string; thread?: string }>('mail.send', {
        accountId: m.accountId, to: join(m.to), cc: join(m.cc), bcc, subject: m.subject, body: text, html, replyTo: m.replyTo, forwardOf: m.forwardOf, files: this.files.get(m.id) ?? [], opened: m.opened, ...way && { crypt: way.kind, sign: way.sign, encrypt: way.encrypt },
      })
      this.setFiles(m.id, []); this.quotes.delete(m.id)
      this.change({ messages: this.data.messages.filter(x => x.id !== m.id) })
      if (m.watchDays) this.watch({ ...m, thread: r.thread, date: Date.now() }, m.watchDays)
      this.set({ composeId: this.ui.composeId === m.id ? undefined : this.ui.composeId })
      this.toast(r.warning ?? 'Odesláno')
      void this.sync(false)
    } catch (e) {
      if (e instanceof SignedOut) this.problem(e)
      else {
        this.toast(`Neodesláno, zpráva zůstala v Konceptech. ${say(e)}`)
        if (m.sendAt) this.remind?.('Zpráva se neodeslala', `${m.subject || '(bez předmětu)'} zůstala v Konceptech.`)
      }
    } finally { this.set({ sending: false }); this.outbox() }
  }
  private quoteHead(m: Message) { return (m.quoteText ?? '').split('\n\n')[0] }
  /** HTML citace; když původní zpráva už není, poslouží uložený text. */
  async quote(m: Message): Promise<string> {
    const ready = this.quotes.get(m.id)
    if (ready !== undefined) return ready
    const source = m.replyTo ?? m.forwardOf
    let html = ''
    if (this.live && source && !m.opened) {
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
    if (view === 'waiting') return !!this.watchOf(m)
    const { kind, a, f } = parseView(view)
    if (kind === 'folder') return m.accountId === a && m.folder === f && (f !== 'inbox' || inbox)
    return live && m.labelIds.includes(a)
  }

  get visible(): Message[] {
    const { view, filter, selection, search, everywhere } = this.ui
    const key = [this.data.messages, this.data.watches, this.data.labels, view, filter, selection, search, everywhere, this.hits]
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
    if (this.index?.messages !== this.data.messages || this.index.watches !== this.data.watches) this.index = { messages: this.data.messages, watches: this.data.watches, counts: new Map() }
    let n = this.index.counts.get(view)
    if (n === undefined) {
      const every = view === 'flagged' || view === 'snoozed' || view === 'waiting' || view.endsWith(':drafts')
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
    const fixed: Record<string, string> = { all: 'Vše doručené', unread: 'Nepřečtené', flagged: 'S příznakem', snoozed: 'Odložené', waiting: 'Čeká na odpověď' }
    const { kind, a, f } = parseView(view)
    return fixed[view] ?? (kind === 'folder' ? this.folderTitle(a, f) : this.label(a)?.name ?? 'Štítek')
  }

  /** Česky i anglicky: od:, komu:, predmet:, stitek:, je:, ma:, po: a pred:. Minus na začátku slova znamená vyloučit. */
  matches(m: Message, query: string) {
    if (!query.trim()) return true
    const ready = this.hits?.q === fold(query).split(/\s+/).filter(x => x && !FIND.test(x)).join(' '), hit = ready && this.hits!.ids.has(m.id)
    const all = fold([m.fromName, m.fromAddress, m.to, m.subject, m.body].join(' '))
    return fold(query).split(/\s+/).filter(Boolean).every(word => {
      const not = /^-./.test(word), token = not ? word.slice(1) : word, field = FIND.test(token)
      // Motor zná celý text; než odpoví, stačí začátek zprávy.
      if (not && !field) return ready ? hit : !all.includes(token)
      return this.finds(m, token, all, hit) !== not
    })
  }
  private finds(m: Message, token: string, all: string, hit: boolean) {
    const i = token.indexOf(':'), value = token.slice(i + 1)
    switch (i > 0 ? token.slice(0, i) : '') {
      case 'od': case 'from': return fold(`${m.fromName} ${m.fromAddress}`).includes(value)
      case 'komu': case 'to': return fold(`${m.to} ${m.cc}`).includes(value)
      case 'po': case 'after': { const t = findDate(value); return t === undefined || m.date >= t }
      case 'pred': case 'before': { const t = findDate(value); return t === undefined || m.date < t }
      case 'predmet': case 'subject': return fold(m.subject).includes(value)
      case 'stitek': case 'label': return m.labelIds.some(l => fold(this.label(l)?.name ?? '').includes(value))
      case 'je': case 'is': if (value === 'neprectene' || value === 'unread') return m.unread; if (value === 'priznak' || value === 'flagged') return m.flagged; break
      case 'ma': case 'has': if (value === 'priloha' || value === 'attachment') return m.attachments.length > 0; break
    }
    return hit || all.includes(token)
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
    clearTimeout(this.readTimer)
    const wait = this.opt('markRead'), read = () => { if (this.message(id)?.unread && this.current?.id === id) this.update([id], () => ({ unread: false })) }
    if (wait === 0) read(); else if (wait > 0) this.readTimer = setTimeout(read, wait * 1000)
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
    const down = list.slice(last + 1).find(free), up = list.slice(0, Math.max(last, 0)).reverse().find(free), after = this.opt('after')
    const next = last < 0 || after === 'list' ? undefined : after === 'prev' ? up ?? down : down ?? up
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
  trash(ids: string[], advance = true, sure = false): void {
    const all = ids.flatMap(id => this.message(id) ?? [])
    const drafts = this.live ? all.filter(m => m.folder === 'drafts') : []
    if (drafts.length) return this.discard(drafts.map(m => m.id))
    const dead = all.filter(m => m.folder === 'trash')
    if (dead.length) return this.purge(dead.map(m => m.id))
    if (ids.length && this.opt('askTrash') && !sure) return this.set({ ask: { title: ids.length > 1 ? `Smazat zprávy (${ids.length})?` : 'Smazat zprávu?', text: 'Přesune se do koše, odkud ji jde vrátit.', label: 'Smazat', run: () => this.trash(ids, advance, true) } })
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
      if (at > from && at <= now) this.remind?.(e.title, e.allDay ? new Date(e.start).toLocaleDateString(LOCALE) : fmtDateTime(e.start))
    }
    for (const t of this.data.tasks) if (!t.done && t.due && t.due > from && t.due <= now) this.remind?.(`Úkol: ${t.title}`, 'Termín právě vypršel.')
  }
  // Hlídání odpovědí
  watchOf(m: Message) {
    if (m.folder !== 'sent') return
    return this.data.watches?.find(w => w.accountId === m.accountId && Math.abs(w.sent - m.date) < 600_000 && (w.thread === m.thread || topic(w.subject) === topic(m.subject) && w.to === splitList(m.to).map(bare).join(', ')))
  }
  watch(m: Message, days: number) {
    const rest = (this.data.watches ?? []).filter(w => w !== this.watchOf(m))
    this.change({ watches: [...rest, { id: uid(), accountId: m.accountId, thread: m.thread ?? m.id, subject: m.subject, to: splitList(m.to).map(bare).join(', '), sent: m.date, until: Math.max(m.date, Date.now()) + days * 86_400_000 }] })
  }
  unwatch(id: string) { this.change({ watches: this.data.watches?.filter(w => w.id !== id) }) }
  /** Vyřadí zprávy, na které přišla odpověď, a připomene ty, u kterých vypršel čas. */
  checkWatches(now = Date.now()) {
    const all = this.data.watches
    // Dokud se nestáhne pošta, mohla by odpověď čekat na serveru.
    if (!all?.length || this.live && (!this.lastFull || this.ui.syncing)) return
    const own = new Set(this.data.accounts.map(a => a.address.toLowerCase()))
    const left = all.filter(w => !this.data.messages.some(m => m.accountId === w.accountId && m.date > w.sent - 60_000 && m.folder !== 'sent' && m.folder !== 'drafts' && !own.has(m.fromAddress.toLowerCase())
      && (!!m.thread && m.thread === w.thread || topic(m.subject) === topic(w.subject) && w.to.split(', ').includes(m.fromAddress.toLowerCase()))))
    const late = left.filter(w => !w.due && w.until <= now)
    if (left.length === all.length && !late.length) return
    this.change({ watches: left.map(w => late.includes(w) ? { ...w, due: true } : w) })
    for (const w of late) this.remind?.('Zatím bez odpovědi', `${w.subject || '(bez předmětu)'} · ${w.to}`)
  }

  // Kontakty
  /** Našeptávání: nejdřív uložené kontakty, pak adresy z pošty. */
  get book(): Contact[] {
    const saved = (this.data.people ?? []).flatMap(p => p.emails.map(address => ({ address, name: p.name }))), known = new Set(saved.map(x => x.address))
    return [...saved, ...this.contacts.filter(c => !known.has(c.address.toLowerCase()))]
  }
  person(address: string) { const a = address.toLowerCase(); return this.data.people?.find(p => p.emails.includes(a)) }
  loadContacts() {
    if (this.live) this.backend!.call<Contact[]>('contacts.list').then(c => { this.contacts = c ?? []; this.emit() }, () => {})
    else { this.contacts = [...new Map(this.data.messages.filter(x => x.folder === 'inbox').map(x => [x.fromAddress, { address: x.fromAddress, name: x.fromName }])).values()]; this.emit() }
  }
  editPerson(p?: Partial<Person>) { this.set({ person: { id: uid(), name: '', emails: [], cal: this.home('people'), ...p } }) }
  savePerson(p: Person) { this.change({ people: [...(this.data.people ?? []).filter(x => x.id !== p.id), p] }); this.set({ person: undefined }); this.soonDav() }
  removePerson(id: string) { this.change({ people: this.data.people?.filter(x => x.id !== id) }); this.soonDav() }
  importPeople(add: Person[]) { const had = new Set(this.data.people?.map(p => p.id)), r = mergePeople(this.data.people ?? [], add); this.change({ people: r.people.map(p => had.has(p.id) ? p : { ...p, cal: this.home('people') }) }); this.soonDav(); return r }
  get groups() { return [...new Set((this.data.people ?? []).flatMap(p => p.groups ?? []))].sort((a, b) => a.localeCompare(b, 'cs')) }
  members(group: string) { return [...new Set((this.data.people ?? []).filter(p => p.groups?.includes(group) && p.emails[0]).map(p => p.emails[0]))] }

  // Synchronizace kalendáře a kontaktů
  /** Kalendář nebo adresář, do kterého jde zapisovat. */
  places(kind: Remote['kind']) { return (this.data.remotes ?? []).filter(r => r.kind === kind && r.on && r.writable) }
  /** Kam uložit novou položku; prázdné znamená jen do tohoto počítače. */
  home(kind: Remote['kind']): string | undefined { const id = this.opt(({ events: 'newCalendar', people: 'newBook', tasks: 'newTasks' } as const)[kind]), l = this.places(kind); return id === 'local' ? undefined : (l.find(r => r.id === id) ?? l[0])?.id }
  readOnly(x: { cal?: string }) { const r = x.cal && this.data.remotes?.find(r => r.id === x.cal); return !!r && !r.writable }
  private davTimer?: ReturnType<typeof setTimeout>
  private davBusy = false
  private davAgain = false
  /** Po místní změně chvíli počká, aby se odeslala najednou. */
  // Synchronizace nastavení mezi počítači přes schránku

  private share?: Share
  private shareBusy?: Promise<void>
  private shareAgain = false
  private shareTimer?: ReturnType<typeof setTimeout>
  private async loadShare() {
    const r = await this.backend!.call<{ account: string; data: Share | null } | null>('share.load').catch(() => null)
    this.share = r ? { ...emptyShare(), ...r.data } : undefined
    this.set({ share: r ? { account: r.account } : undefined })
  }
  private soonShare() { if (!this.share || this.solo) return; clearTimeout(this.shareTimer); this.shareTimer = setTimeout(() => void this.syncShare(), 5000) }
  /** Převezme změny z ostatních počítačů a pošle zdejší. */
  syncShare(): Promise<void> {
    if (!this.live || !this.share || this.solo) return Promise.resolve()
    if (this.shareBusy) { this.shareAgain = true; return this.shareBusy }
    return this.shareBusy = this.shareRound().finally(() => { this.shareBusy = undefined; if (this.shareAgain) { this.shareAgain = false; this.soonShare() } })
  }
  private async shareRound() {
    const own = (p: Partial<NonNullable<UI['share']>>) => this.ui.share && this.set({ share: { ...this.ui.share, ...p } })
    own({ busy: true })
    try {
      const known = this.share!.heads, r = await this.backend!.call<{ heads: string[]; docs: Cloud[] }>('share.pull', { known })
      if (!this.live || !this.share) return
      // Od čtení místních dat po jejich zápis se nečeká, takže se mezitím nic nezmění.
      const next = collect(this.data, this.share), docs = r.docs.reduce(join, {} as Cloud)
      next.doc = join(next.doc, docs)
      // Víc snímků nebo žádný znamená souběh či smazanou složku; uloží se jeden nový.
      if (r.heads.length !== 1 || r.docs.length && JSON.stringify(join(docs, next.doc)) !== JSON.stringify(docs)) next.dirty = true
      await this.shareApply(next, r.heads)
      own({ at: Date.now(), error: undefined })
    } catch (e) { if (e instanceof SignedOut) return this.problem(e); own({ error: say(e) }) } finally { own({ busy: false }) }
  }
  private async shareApply(next: Share, heads: string[]) {
    const { change, share } = apply(this.data, next)
    this.share = { ...share, heads }
    if (Object.keys(change).length) { this.change(change); clearTimeout(this.shareTimer) }
    // Data musí být uložená dřív než záznam o nich, jinak by se po pádu vrátily staré hodnoty jako nová změna.
    await this.syncState(true)
    await this.backend!.call('share.save', { data: this.share })
    if (!share.dirty || !this.share) return
    const doc = prune(share.doc), { head } = await this.backend!.call<{ head: string }>('share.push', { doc, old: heads })
    if (!this.share) return
    this.share = { ...this.share, doc, heads: [head], dirty: false }
    await this.backend!.call('share.save', { data: this.share })
  }
  /** Je v téhle schránce synchronizace z jiného počítače? */
  async lookShare(accountId: string) { return (await this.backend!.call<{ found: boolean }>('share.look', { accountId })).found }
  async startShare(accountId: string, password: string, fresh = false) {
    await this.shareBusy
    await this.backend!.call('share.join', { accountId, password, fresh })
    try {
      const r = await this.backend!.call<{ heads: string[]; docs: Cloud[] }>('share.pull', { known: [] }), { change, share } = first(this.data, r.docs.reduce(join, {} as Cloud))
      this.share = share; this.set({ share: { account: accountId, busy: true } })
      if (Object.keys(change).length) this.change(change)
      await this.shareApply({ ...share, dirty: share.dirty || r.heads.length !== 1 }, r.heads)
      this.set({ share: { account: accountId, at: Date.now() } })
      return r.docs.length > 0
    } catch (e) { this.share = undefined; this.set({ share: undefined }); await this.backend!.call('share.leave', {}).catch(() => {}); throw e }
  }
  /** Vypne synchronizaci tady; nastavení v počítači zůstane. */
  async stopShare(wipe: boolean) {
    clearTimeout(this.shareTimer); await this.shareBusy
    await this.backend!.call('share.leave', { wipe })
    this.share = undefined; this.set({ share: undefined })
  }
  soonDav() { if (!this.live || this.solo || !this.data.remotes?.length) return; clearTimeout(this.davTimer); this.davTimer = setTimeout(() => void this.syncDav(), 1500) }
  async syncDav() {
    if (!this.live || this.solo || !this.data.remotes?.some(r => r.on)) return
    if (this.davBusy) { this.davAgain = true; return }
    this.davBusy = true; this.set({ davSyncing: true })
    const bad: string[] = [], store = this
    const host: DavHost = { get data() { return store.data }, change: p => this.change(p), toast: t => this.toast(t), active: id => this.live && !!this.data.remotes?.some(r => r.id === id && r.on), confirm: (title, text) => new Promise(done => this.set({ ask: { title, text, label: 'Smazat', run: () => done(true), cancel: () => done(false) } })) }
    try {
      for (const r of this.data.remotes.filter(r => r.on)) {
        try { await syncRemote(host, (m, p) => this.backend!.call(m, p), r) } catch (e) { if (e instanceof SignedOut) return this.problem(e); bad.push(say(e)) }
        if (!this.live) return
      }
    } finally { this.davBusy = false; this.set({ davSyncing: false, davProblems: [...new Set(bad)], davAt: bad.length ? this.ui.davAt : Date.now() }) }
    if (this.davAgain) { this.davAgain = false; void this.syncDav() }
  }
  /** Připojí server a zapne všechno, co na něm je. */
  async addDav(source: { name: string; username: string; urls: string[]; account?: string }, password?: string) {
    const r = await this.backend!.call<{ id: string; collections: Omit<Remote, 'id' | 'dav' | 'on'>[] }>('dav.add', { source, password })
    const l = r.collections.filter(c => c.kind !== 'tasks' || this.opt('davTasks'))
    this.change({ remotes: [...this.data.remotes ?? [], ...l.map(c => this.remote(r.id, c))] })
    void this.syncDav()
    return l.length
  }
  private remote(dav: string, c: Omit<Remote, 'id' | 'dav' | 'on'>): Remote { return { id: `${dav}|${c.href}${c.kind === 'tasks' ? '|tasks' : ''}`, dav, href: c.href, name: c.name, color: c.color || undefined, kind: c.kind, writable: c.writable, on: true } }
  /** Zapne srovnávání úkolů na připojených serverech; vypnutí nechá úkoly v počítači. */
  async setDavTasks(on: boolean) {
    if (!on) {
      this.dropRemotes((this.data.remotes ?? []).filter(r => r.kind === 'tasks').map(r => r.id), true)
      this.change({ remotes: this.data.remotes?.filter(r => r.kind !== 'tasks') }); this.setOpt('davTasks', false)
      return 0
    }
    const found: Remote[] = []
    for (const { id } of await this.backend!.call<{ id: string }[]>('dav.list')) found.push(...(await this.backend!.call<Omit<Remote, 'id' | 'dav' | 'on'>[]>('dav.collections', { id })).filter(c => c.kind === 'tasks').map(c => this.remote(id, c)))
    this.setOpt('davTasks', true)
    this.change({ remotes: [...(this.data.remotes ?? []).filter(r => r.kind !== 'tasks'), ...found] }); void this.syncDav()
    return found.length
  }
  /** Přestane srovnávat; na serveru nic nemaže. Položky buď zůstanou jen tady, nebo z MailPointu zmizí. */
  dropRemotes(ids: string[], keep: boolean) {
    const gone = new Set(ids), rest = <T extends { cal?: string }>(l: T[] = []) => keep ? l.map(x => x.cal && gone.has(x.cal) ? { ...x, cal: undefined } : x) : l.filter(x => !x.cal || !gone.has(x.cal))
    this.change({ events: rest(this.data.events), people: rest(this.data.people), tasks: rest(this.data.tasks), links: this.data.links?.filter(l => !gone.has(l.remote)) })
  }
  toggleRemote(id: string, on: boolean) { if (!on) this.dropRemotes([id], false); this.change({ remotes: this.data.remotes?.map(r => r.id === id ? { ...r, on } : r) }); if (on) void this.syncDav() }
  async removeDav(dav: string, keep: boolean) {
    await this.backend!.call('dav.remove', { id: dav })
    this.dropRemotes((this.data.remotes ?? []).filter(r => r.dav === dav).map(r => r.id), keep)
    this.change({ remotes: this.data.remotes?.filter(r => r.dav !== dav) }); this.set({ davProblems: [] })
  }
  /** Přesune místní položky na server. */
  upload(kind: Remote['kind'], to: string) {
    if (kind === 'events') this.change({ events: this.data.events.map(e => e.cal ? e : { ...e, cal: to }) }); else if (kind === 'tasks') this.change({ tasks: this.data.tasks.map(t => t.cal ? t : { ...t, cal: to }) }); else this.change({ people: this.data.people?.map(p => p.cal ? p : { ...p, cal: to }) })
    void this.syncDav()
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
      const has = (field: RuleField, words: string) => { const text = fold(field === 'sender' ? `${m.fromName} ${m.fromAddress}` : field === 'to' ? `${m.to} ${m.cc}` : m[field]); return words.split(';').map(w => fold(w.trim())).some(w => w && text.includes(w)) }
      if (!has(r.field, r.contains) || r.not?.trim() && has(r.notField ?? 'subject', r.not)) continue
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
  newDraft(d: Partial<Message> = {}): string {
    const { kind, a } = parseView(this.ui.view)
    const accountId = d.accountId ?? (kind === 'folder' ? a : (this.account(this.opt('defaultAccount')) ?? this.data.accounts[0]).id), account = this.account(accountId)
    const signature = this.signatureFor(accountId, d.replyTo || d.forwardOf ? 'reply' : 'new'), sign = signatureHtml(signature)
    const m: Message = {
      id: uid(), folder: 'drafts', fromName: account?.fullName ?? ME, fromAddress: account?.address ?? '',
      to: '', cc: '', subject: '', date: Date.now(), unread: false, flagged: false, pinned: false, labelIds: [], attachments: [], ...d, accountId,
      html: `${d.body ? textToHtml(d.body) : '<div><br></div>'}${sign && `<div><br></div>${sign}`}`,
      body: `${d.body ?? ''}${sign && `\n\n${htmlToText(signature!.html)}`}`,
    }
    this.closeCompose()
    this.change({ messages: [...this.data.messages, m] })
    this.compose(m.id)
    this.loadContacts()
    return m.id
  }
  /** Seznam nese jen začátek textu, do citace je potřeba celý. */
  respond(kind: 'reply' | 'all' | 'forward', m: Message, text = '') {
    if (!this.live) return this.write(kind, m, text)
    const o = this.opened.get(m.id)
    if (o?.text !== undefined) {
      const id = this.write(kind, { ...this.readable(m), body: o.text }, text)
      if (o.encrypted && id) this.update([id], () => ({ encrypt: true }))
      if (id) this.quotes.set(id, o.html ? this.clean(o.html) : textToHtml(o.text))
      return
    }
    this.backend!.call<{ text: string; html: string | null }>('mail.body', { id: m.id }).then(b => {
      this.write(kind, { ...m, body: b.text }, text)
      if (this.ui.composeId) this.quotes.set(this.ui.composeId, b.html ? this.clean(b.html) : textToHtml(b.text))
    }, e => this.toast(say(e)))
  }
  private write(kind: 'reply' | 'all' | 'forward', m: Message, text: string): string | undefined {
    const own = this.data.accounts.map(a => a.address.toLowerCase())
    const prefix = kind === 'forward' ? 'Fwd:' : 'Re:'
    const subject = m.subject.toLowerCase().startsWith(prefix.toLowerCase()) ? m.subject : `${prefix} ${m.subject}`
    // Koncepty se ukládají při psaní, dlouhá citace by je zbytečně zdržovala.
    const body = m.body.slice(0, 50_000)
    if (kind === 'forward') return this.newDraft({
      accountId: m.accountId, subject, attachments: m.attachments, forwardOf: m.id, opened: m.opened, body: text,
      quoteText: `---------- Přeposlaná zpráva ----------\nOd: ${m.fromName} <${m.fromAddress}>\nDatum: ${fmtDateTime(m.date)}\nPředmět: ${m.subject}\nKomu: ${m.to}\n\n${body}`,
    })
    // U vlastní odeslané zprávy odpovídáme původnímu příjemci.
    const primary = own.includes(m.fromAddress.toLowerCase()) ? splitList(m.to) : [m.fromAddress]
    const rest = kind === 'reply' ? [] : [...splitList(m.to), ...splitList(m.cc)].filter(x => !own.includes(x.toLowerCase()) && !primary.includes(x))
    return this.newDraft({
      accountId: m.accountId, replyTo: m.id, opened: m.opened, subject, to: primary.join(', '), cc: [...new Set(rest)].join(', '), body: text,
      quoteText: !this.opt('quote') ? undefined : `${fmtDateTime(m.date)}, ${m.fromName} <${m.fromAddress}>:\n\n${body.split('\n').map(l => `> ${l}`).join('\n')}`,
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
    const a = this.account(accountId)!, m = this.message(id)!, kind = m.replyTo || m.forwardOf ? 'reply' : 'new'
    const old = signatureHtml(this.signatureFor(m.accountId, kind))
    this.update([id], () => ({ accountId, fromAddress: a.address, fromName: a.fullName ?? m.fromName }))
    this.putSignature(id, this.signatureFor(accountId, kind), old)
  }
  /** Bez `only` nahradí jakýkoli podpis, jinak jen ten nezměněný. */
  putSignature(id: string, sign?: Signature, only?: string) {
    const m = this.message(id), next = signatureHtml(sign)
    if (!m?.html || only === next) return
    const html = this.swap(m.html, next, only)
    if (html !== m.html) this.update([id], () => ({ html, body: htmlToText(html) }))
  }
  discard(ids: string | string[]): void {
    const list = [ids].flat()
    if (!this.live) return this.trash(list)
    if (this.solo) return this.set({ ask: { title: 'Zahodit koncept?', text: 'Rozepsaná zpráva se smaže.', label: 'Zahodit', run: () => { this.change({ messages: this.data.messages.filter(m => !list.includes(m.id)) }); void this.leave() } } })
    const before = this.data.messages.filter(m => list.includes(m.id))
    this.set({ composeId: list.includes(this.ui.composeId ?? '') ? undefined : this.ui.composeId, selection: [] })
    this.change({ messages: this.data.messages.filter(m => !list.includes(m.id)) })
    this.toast(list.length === 1 ? 'Koncept zahozen' : `Zahozené koncepty: ${list.length}`, before)
  }
  closeCompose() {
    const m = this.message(this.ui.composeId)
    this.set({ composeId: undefined })
    this.outbox()
    const flat = (x: string) => x.replace(/\s+/g, ' ').trim(), signs = (this.data.signatures ?? []).map(x => flat(htmlToText(x.html)))
    if (m?.folder === 'drafts' && !m.to && !m.cc && !m.bcc && !m.subject && ['', ...signs].includes(flat(m.body)) && !m.replyTo && !m.forwardOf && !this.files.get(m.id)?.length && (!m.html?.includes('<img') || (this.data.signatures ?? []).some(x => m.html!.includes(x.html))))
      this.change({ messages: this.data.messages.filter(x => x.id !== m.id) })
  }
  /** V ukázce se zpráva jen přesune do Odeslaných, nikam neodchází. */
  send(id: string, sure = false, at?: number) {
    const m = this.message(id)
    if (!m || !recipientsOk(m)) return false
    const doubt = this.opt('warnSubject') && !m.subject.trim() ? 'Zpráva nemá předmět.' : this.opt('warnFiles') && /přílo[hz]|attach/i.test(m.body) && !this.files.get(id)?.length && !(m.forwardOf && m.attachments.length) ? 'V textu píšeš o příloze, ale žádná není přidaná.' : ''
    if (doubt && !sure) { this.set({ ask: { title: 'Odeslat i tak?', text: doubt, label: 'Odeslat', run: () => this.send(id, true, at) } }); return true }
    const way = this.live ? this.cryptWay(m) : undefined
    if (way?.problem) { this.toast(way.problem); return true }
    if (!this.live) {
      this.update([id], m => ({ folder: 'sent', date: Date.now(), thread: m.thread ?? m.id }))
      if (m.watchDays) this.watch(this.message(id)!, m.watchDays)
      if (this.ui.composeId === id) this.set({ composeId: undefined })
      this.toast('Uloženo do Odeslaných. V ukázkovém režimu se nic neodeslalo.')
      return true
    }
    const wait = this.hold ? this.opt('undoSeconds') : 0
    if (!at && !wait && !this.solo) { if (!this.ui.sending) void this.deliver(m); return true }
    const sendAt = at ?? Date.now() + wait * 1000
    if (this.solo) {
      this.update([id], () => ({ sendAt, fileNames: this.files.get(id)?.map(f => f.name) }))
      void this.flush(id).then(ok => {
        if (ok) return this.backend!.closeDraft!()
        this.update([id], () => ({ sendAt: undefined }))
        this.toast('Zprávu se nepodařilo předat k odeslání. Zkus to znovu.')
      })
      return true
    }
    this.update([id], () => ({ sendAt, fileNames: this.files.get(id)?.map(f => f.name) }))
    if (this.ui.composeId === id) this.set({ composeId: undefined })
    this.outbox()
    this.sendToast(id)
    return true
  }
  private sendToast(id: string) {
    const at = this.message(id)!.sendAt!, later = at > Date.now() + 31_000
    this.toast(later ? `Odejde ${fmtDateTime(at)}. Počítač i MailPoint musí být zapnuté.` : 'Odesílám…', undefined, { label: later ? 'Zrušit' : 'Zpět', run: () => this.recall(id) })
  }
  /** Zastaví zprávu, která ještě neodešla, a otevře ji k úpravám. */
  recall(id: string) {
    if (!this.message(id)?.sendAt) return this.toast('Zpráva už odešla.')
    this.update([id], () => ({ sendAt: undefined }))
    this.set({ section: 'mail', toast: undefined, action: undefined })
    this.compose(id)
  }
  /** Odešle zprávy, jejichž čas nastal. Otevřený koncept počká na zavření. */
  outbox(now = Date.now()): void {
    clearTimeout(this.outTimer)
    if (!this.live || this.solo || !this.filesReady) return
    const queue = this.data.messages.filter(m => m.folder === 'drafts' && m.sendAt && !this.ui.locked?.includes(m.accountId) && m.id !== this.ui.composeId && !this.windows.has(m.id)).sort((a, b) => a.sendAt! - b.sendAt!), m = queue[0]
    if (!m || this.ui.sending) return
    if (m.sendAt! > now) { this.outTimer = setTimeout(() => this.outbox(), Math.min(m.sendAt! - now, 60_000)); return }
    // Čas se smaže před odesláním, aby zpráva ani po pádu aplikace neodešla dvakrát.
    this.update([m.id], () => ({ sendAt: undefined }))
    const have = this.files.get(m.id)?.length ?? 0
    if (have < (m.fileNames?.length ?? 0)) {
      this.toast('Zpráva se neodeslala, chybí přílohy. Najdeš ji v Konceptech.')
      this.remind?.('Zpráva se neodeslala', `${m.subject || '(bez předmětu)'}: chybí přílohy.`)
      return this.outbox()
    }
    void this.syncState(true).then(() => this.deliver(m))
  }
  setFiles(id: string, files: OutFile[]) {
    if (files.length) this.files.set(id, files); else this.files.delete(id)
    this.fileJob = Promise.resolve(this.vault?.put(id, files)).catch(() => this.toast('Přílohy se nepodařilo uložit, zůstanou jen do zavření aplikace.'))
    this.set({})
  }
  private async restoreFiles() {
    this.filesReady = false
    // Úložiště může být hned po spuštění ještě zaneprázdněné.
    let saved: [string, OutFile[]][] = []
    for (let i = 0; i < 4; i++) try { saved = await this.vault?.all() ?? []; break } catch { await new Promise(r => setTimeout(r, 300)) }
    this.filesReady = true
    for (const [id, files] of saved) if (this.message(id)?.folder === 'drafts') this.files.set(id, files); else void this.vault!.put(id, []).catch(() => {})
  }

  // Nastavení, podpisy a šablony
  opt<K extends keyof Options>(key: K): Options[K] {
    const v = this.data.options?.find(o => o.id === key)?.value
    return typeof v === typeof OPTIONS[key] ? v as Options[K] : OPTIONS[key]
  }
  setOpt<K extends keyof Options>(key: K, value: Options[K]) { this.putOption(key, value === OPTIONS[key] ? undefined : value) }
  private putOption(id: string, value: unknown) {
    const rest = (this.data.options ?? []).filter(o => o.id !== id)
    this.change({ options: value === undefined ? rest : [...rest, { id, value }] })
  }
  /** '' znamená bez podpisu; odpovědi bez vlastní volby přebírají podpis nových zpráv. */
  signatureId(accountId: string, kind: 'new' | 'reply'): string {
    const get = (k: string) => this.data.options?.find(o => o.id === `sign:${k}:${accountId}`)?.value as string | undefined
    return (kind === 'reply' ? get('reply') : undefined) ?? get('new') ?? ''
  }
  signatureFor(accountId: string, kind: 'new' | 'reply') { return this.data.signatures?.find(x => x.id === this.signatureId(accountId, kind)) }
  setSignature(accountId: string, kind: 'new' | 'reply', id?: string) { this.putOption(`sign:${kind}:${accountId}`, id) }
  replySignatureOwn(accountId: string) { return !!this.data.options?.some(o => o.id === `sign:reply:${accountId}`) }
  markOff(address: string) { this.putOption(`off:${address.toLowerCase()}`, Date.now()) }
  muted(accountId: string) { return !!this.data.options?.some(o => o.id === `mute:${accountId}`) }
  setMuted(accountId: string, on: boolean) { this.putOption(`mute:${accountId}`, on || undefined) }
  /** Slova, která si uživatel přidal do slovníku. */
  get learned() { return (this.data.options ?? []).filter(o => o.id.startsWith('word:')).map(o => o.id.slice(5)).sort((a, b) => a.localeCompare(b, 'cs')) }
  known(word: string) { return !!this.data.options?.some(o => o.id === `word:${word}` || o.id === `word:${word.toLowerCase()}`) }
  learn(word: string, on: boolean) { this.putOption(`word:${word}`, on || undefined) }
  /** Dřívější textový podpis účtu se jednou převede na nový. */
  private upgradeSignatures() {
    for (const a of this.data.accounts) {
      const text = a.signature?.trim()
      if (!text) continue
      const id = `s-${a.id}`
      if (!this.data.signatures?.some(x => x.id === id)) this.change({ signatures: [...this.data.signatures ?? [], { id, name: a.name, html: textToHtml(text) }] })
      if (!this.data.options?.some(o => o.id === `sign:new:${a.id}`)) this.setSignature(a.id, 'new', id)
      void this.syncState(true).then(() => this.saved.signatures?.some(x => x.id === id) ? this.updateAccount(a.id, { signature: '' }) : undefined).catch(() => {})
    }
  }
  get templates(): Template[] { return this.data.templates ?? TEMPLATES }
  /** Šablona vyplněná pro odpověď na zprávu, nebo pro rozepsaný koncept. */
  fill(t: Template, m: Message) {
    const a = this.account(m.accountId), draft = m.folder === 'drafts', name = draft ? this.book.find(c => c.address === splitList(m.to)[0]?.toLowerCase())?.name ?? '' : m.fromName
    return fillTemplate(t.text, { me: a?.fullName || ME, to: name, signed: draft ? !!m.html?.includes('mp-signature') : !!this.signatureFor(m.accountId, 'reply') })
  }
  /** Záloha neobsahuje poštu, koncepty ani hesla. */
  exportSettings() {
    const { labels, rules, events, tasks, signatures, options, people } = this.data
    // Napojení na server platí jen pro tento počítač.
    const local = <T extends { cal?: string }>(l: T[] = []) => l.map(x => ({ ...x, cal: undefined }))
    return JSON.stringify({ mailpoint: 1, labels, rules, events: local(events), tasks: local(tasks), signatures: signatures ?? [], templates: this.templates, options: options?.filter(o => !['newCalendar', 'newBook', 'newTasks', 'davTasks', 'away', 'crypt', 'cryptSign'].includes(o.id)) ?? [], people: local(people) }, null, 1)
  }
  importSettings(text: string) {
    let d: Record<string, unknown>
    try { d = JSON.parse(text) } catch { throw new Error('Soubor není záloha MailPointu.') }
    if (d?.mailpoint !== 1) throw new Error('Soubor není záloha MailPointu.')
    const list = <T extends { id: string }>(key: string, mine: T[] = [], ok: (x: T) => boolean): T[] => {
      const add = (Array.isArray(d[key]) ? d[key] as T[] : []).filter(x => x && typeof x.id === 'string' && ok(x)), ids = new Set(add.map(x => x.id))
      const old = new Map(mine.map(x => [x.id, x as { cal?: string }]))
      return [...mine.filter(x => !ids.has(x.id)), ...add.map(x => old.get(x.id)?.cal ? { ...x, cal: old.get(x.id)!.cal } : x)]
    }
    const str = (...x: unknown[]) => x.every(v => typeof v === 'string')
    this.change({
      labels: list('labels', this.data.labels, x => str(x.name, x.color)), rules: list('rules', this.data.rules, x => str(x.name, x.contains, x.field)),
      events: list('events', this.data.events, x => str(x.title) && x.end > x.start), tasks: list('tasks', this.data.tasks, x => str(x.title)),
      signatures: list<Signature>('signatures', this.data.signatures, x => str(x.name, x.html)).map(x => ({ ...x, html: this.clean(x.html) })),
      templates: list('templates', this.data.templates, x => str(x.title, x.text)), options: list('options', this.data.options, x => 'value' in x),
      people: list('people', this.data.people, x => str(x.name) && Array.isArray(x.emails) && str(...x.emails)),
    })
  }

  // Kalendář a úkoly
  importEvents(add: CalendarEvent[]) {
    const ids = new Set(add.map(e => e.id)), old = new Map(this.data.events.map(e => [e.id, e])), events = add.map(e => ({ ...e, cal: old.has(e.id) ? old.get(e.id)!.cal : this.home('events') }))
    this.change({ events: [...this.data.events.filter(e => !ids.has(e.id)), ...events] })
    this.soonDav()
  }
  /** Pozvánka z emailu. Zrušenou schůzku z kalendáře odebere. */
  importInvite(text: string): string {
    const { events, skipped } = parseIcs(text), ids = new Set(events.map(e => e.id)), had = this.data.events.filter(e => ids.has(e.id)), cancel = parseInvite(text)?.method === 'CANCEL'
    // Změna nebo zrušení jednoho termínu ho musí vyřadit z řady, jinak by v kalendáři zůstal i ten původní.
    let one = false
    const holes = () => this.change({ events: this.data.events.map(b => {
      const skip = b.repeat && b.uid ? events.filter(e => e.uid === b.uid && e.at !== undefined && !b.skip?.includes(e.at)).map(e => e.at!) : []
      if (skip.length) one = true
      return skip.length ? { ...b, skip: [...b.skip ?? [], ...skip] } : b
    }) })
    if (cancel) {
      had.forEach(e => this.removeEvent(e)); holes()
      if (one) this.soonDav()
      return had.length || one ? events[0]?.at !== undefined ? 'Termín je zrušený, z kalendáře zmizel.' : 'Schůzka je zrušená, z kalendáře zmizela.' : 'Schůzka je zrušená, v kalendáři nebyla.'
    }
    if (!events.length) return skipped ? 'Událost se složitým opakováním zatím neumím přidat.' : 'V pozvánce není žádná událost.'
    this.importEvents(events.map(e => ({ ...e, color: this.opt('eventColor'), ...(this.opt('eventRemind') >= 0 && { remind: this.opt('eventRemind') }) }))); holes()
    return `Přidáno do kalendáře: ${events[0].title}, ${events[0].allDay ? new Date(events[0].start).toLocaleDateString(LOCALE) : fmtDateTime(events[0].start)}`
  }
  answerOf(id: string) { return this.data.options?.find(o => o.id === `inv:${id}`)?.value as Answer | undefined }
  /** Účet, na který pozvánka přišla. */
  invited(m: Message, i: Invite) { return this.data.accounts.find(a => i.people.some(p => p.address === a.address.toLowerCase())) ?? this.account(m.accountId) }
  /** Odpoví pořadateli a podle odpovědi upraví kalendář. */
  async answerInvite(m: Message, text: string, answer: Answer): Promise<string> {
    const i = parseInvite(text), a = i && this.invited(m, i)
    if (!i?.organizer || !a) throw new Error('Pozvánka nemá pořadatele, kterému by šlo odpovědět.')
    const name = a.fullName || a.address, [subject, verb] = { ACCEPTED: ['Přijato', 'přijímá pozvánku'], TENTATIVE: ['Možná', 'možná přijde'], DECLINED: ['Odmítnuto', 'odmítá pozvánku'] }[answer]
    await this.backend!.call('mail.send', { accountId: a.id, to: i.organizer.address, cc: '', bcc: '', subject: `${subject}: ${i.title}`, body: `${name} ${verb}: ${i.title}`, files: [], calendar: replyIcs(text, { address: a.address, name }, answer) })
    this.putOption(`inv:${i.uid}`, answer)
    if (answer === 'DECLINED') { const ids = new Set(parseIcs(text).events.map(e => e.id)); this.data.events.filter(e => ids.has(e.id)).forEach(e => this.removeEvent(e)); return 'Odmítnuto, pořadatel dostal odpověď.' }
    const done = this.importInvite(text)
    return `Odpověď odeslána. ${done}`
  }
  newEvent(day = Date.now(), m?: Message, exact = false) {
    const d = new Date(day); if (!exact) d.setHours(Math.min(new Date().getHours() + 1, 22), 0, 0, 0)
    this.set({ event: { id: uid(), title: m?.subject ?? '', start: d.getTime(), end: d.getTime() + this.opt('eventMinutes') * 60_000, notes: m ? `Ze zprávy od: ${m.fromName}` : '', color: this.data.remotes?.find(r => r.id === this.home('events'))?.color ?? this.opt('eventColor'), cal: this.home('events'), messageId: m?.id, remind: this.opt('eventRemind') < 0 ? undefined : this.opt('eventRemind') } })
  }
  saveEvent(e: CalendarEvent) {
    // Upravené výskyty zůstávají ve stejném kalendáři jako jejich opakovaná událost.
    const old = this.data.events.find(y => y.id === e.id), kin = (x: CalendarEvent) => !!e.uid && x.uid === e.uid && x.cal === old?.cal
    const at = (x: CalendarEvent) => old && e.at === undefined && x.at !== undefined && e.start !== old.start ? { at: restart({ ...old, skip: [x.at] }, e.start, e.end).skip![0] } : {}
    this.change({ events: [...this.data.events.filter(x => x.id !== e.id).map(x => kin(x) ? { ...x, cal: e.cal, ...at(x) } : x), e] })
    this.set({ event: undefined }); this.soonDav()
  }
  removeEvent(e: CalendarEvent) {
    this.change({ events: this.data.events.filter(x => x.id !== e.id && !(e.uid && e.at === undefined && x.uid === e.uid && x.cal === e.cal)) })
    this.set({ event: undefined }); this.soonDav()
  }
  /** Účet, ze kterého se píše, když není zvolený jiný. */
  sender() { return (this.account(this.opt('defaultAccount')) ?? this.data.accounts[0]).id }
  /** Uloží jeden výskyt zvlášť; zbytek řady zůstane, jak je. */
  saveOne(id: string, at: number, p: Partial<CalendarEvent>) {
    const base = this.data.events.find(e => e.id === id)
    if (!base) return
    const own = base.uid ?? base.id.replace(/^ics:/, ''), { repeat: _r, until: _u, every: _e, days: _d, nth: _n, count: _c, skip: _s, ...plain } = { ...base, ...p }
    this.change({ events: [...this.data.events.map(e => e.id === id ? { ...e, uid: own, skip: [...e.skip ?? [], at] } : e), { ...plain, id: uid(), uid: own, at, cal: base.cal }] })
    this.set({ event: undefined, occurrence: undefined }); this.soonDav()
  }
  /** Jeden termín schůzky s hosty: nejdřív jim odejde zpráva, pak se uloží. */
  async saveOneWithGuests(base: CalendarEvent, at: number, p: CalendarEvent) {
    const same = facts({ ...p, repeat: undefined }) === facts({ ...base, start: at, end: at + base.end - base.start, repeat: undefined })
    if (!base.guests?.length || same) return this.saveOne(base.id, at, p)
    const next = { ...p, sent: (base.sent ?? 0) + 1, guests: base.guests.map(g => ({ ...g, status: undefined })) }
    await this.mailInvite({ ...next, uid: base.uid ?? base.id.replace(/^ics:/, ''), at, repeat: undefined, skip: undefined }, next.guests, 'REQUEST', true)
    this.saveOne(base.id, at, next); this.toast('Uloženo, hosté dostali změnu termínu.')
  }
  async skipOneWithGuests(base: CalendarEvent, at: number) {
    if (base.guests?.length) await this.mailInvite({ ...base, uid: base.uid ?? base.id.replace(/^ics:/, ''), sent: (base.sent ?? 0) + 1, at, start: at, end: at + base.end - base.start, repeat: undefined, skip: undefined }, base.guests, 'CANCEL')
    this.skipOne(base.id, at)
    if (base.guests?.length) this.toast('Termín je zrušený, hosté dostali zprávu.')
  }
  /** Uloží událost a hostům pošle pozvánku, změnu nebo zrušení. */
  async saveWithGuests(e: CalendarEvent) {
    const old = this.data.events.find(x => x.id === e.id), guests = e.guests ?? [], gone = (old?.guests ?? []).filter(g => !guests.some(x => x.address === g.address))
    const changed = facts(old) !== facts(e)
    // Beze změny dostanou pozvánku jen noví lidé.
    const to = changed ? guests : guests.filter(g => !old?.guests?.some(x => x.address === g.address)), next = { ...e, uid: e.uid ?? e.id.replace(/^ics:/, ''), sent: old?.guests ? (old.sent ?? 0) + (changed || gone.length ? 1 : 0) : 0, guests: guests.length ? guests.map(g => changed && old ? { ...g, status: undefined } : g) : undefined }
    if (to.length) await this.mailInvite(next, to, 'REQUEST', !!old?.guests && changed)
    if (gone.length) await this.mailInvite(next, gone, 'CANCEL')
    this.saveEvent(next)
    this.toast(to.length ? `Uloženo, pozvánka odešla: ${to.map(g => g.name || g.address).join(', ')}` : 'Uloženo')
  }
  async cancelWithGuests(e: CalendarEvent) {
    if (e.guests?.length) await this.mailInvite({ ...e, sent: (e.sent ?? 0) + 1 }, e.guests, 'CANCEL')
    this.removeEvent(e); this.toast('Schůzka je zrušená, hosté dostali zprávu.')
  }
  private async mailInvite(e: CalendarEvent, to: Guest[], method: 'REQUEST' | 'CANCEL', update = false) {
    const a = this.account(e.host ?? '') ?? this.data.accounts[0], when = e.allDay ? new Date(e.start).toLocaleDateString(LOCALE) : `${fmtDateTime(e.start)} – ${fmtDateTime(e.end)}`
    const head = method === 'CANCEL' ? 'Zrušeno' : update ? 'Změna' : 'Pozvánka'
    await this.backend!.call('mail.send', { accountId: a.id, to: to.map(g => g.address).join(', '), cc: '', bcc: '', subject: `${head}: ${e.title}`, files: [],
      body: [`${head}: ${e.title}`, `Kdy: ${when}`, e.place && `Kde: ${e.place}`, e.notes && `\n${e.notes}`].filter(Boolean).join('\n'), calendar: inviteIcs(e, { address: a.address, name: a.fullName || a.address }, method === 'CANCEL' ? to : e.guests ?? to, method, this.data.events) })
  }
  /** Zapíše odpověď hosta. Odpovídat může jen ten, komu pozvánka přišla. */
  guestAnswered(m: Message, i: Invite) {
    const p = i.people[0], e = this.data.events.find(e => e.uid === i.uid && e.at === i.event?.at && e.guests?.some(g => g.address === p?.address))
    if (i.method !== 'REPLY' || !e || p.address !== m.fromAddress.toLowerCase() || e.guests!.find(g => g.address === p.address)!.status === p.status) return
    this.change({ events: this.data.events.map(x => x.id === e.id ? { ...x, guests: x.guests!.map(g => g.address === p.address ? { ...g, status: p.status } : g) } : x) })
  }
  async inviteText(m: Message): Promise<string | undefined> {
    const at = m.attachments.findIndex(a => /\.ics$/i.test(a.name))
    if (at < 0) return
    const f = await this.backend!.call<{ data: string }>('mail.attachment', { id: m.id, index: m.attachments[at].index ?? at })
    return new TextDecoder().decode(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)))
  }
  /** Vynechá jeden výskyt opakované události. */
  skipOne(id: string, start: number) {
    this.change({ events: this.data.events.map(e => e.id === id ? { ...e, skip: [...e.skip ?? [], start] } : e) })
    this.set({ event: undefined, occurrence: undefined }); this.soonDav()
  }
  addTask(title: string, due?: number, messageId?: string) {
    this.change({ tasks: [...this.data.tasks, { id: uid(), title, due, done: false, messageId, cal: this.home('tasks') }] }); this.soonDav()
    if (messageId) this.toast('Úkol vytvořen')
  }
  setTask(id: string, p: Partial<Task>) { this.change({ tasks: this.data.tasks.map(t => t.id === id ? { ...t, ...p } : t) }); this.soonDav() }
  removeTask(id: string) { this.change({ tasks: this.data.tasks.filter(t => t.id !== id) }); this.soonDav() }

  // Nepřítomnost
  get away(): Away { return { ...AWAY, ...this.data.options?.find(o => o.id === 'away')?.value as Partial<Away> | undefined } }
  /** Nové zapnutí začíná od začátku, takže odpověď dostane i ten, kdo ji měl minule. */
  setAway(p: Partial<Away>) {
    const old = this.away, fresh = p.on && !old.on
    this.putOption('away', { ...old, ...p, ...(fresh && { since: Date.now(), told: {} }) })
  }
  /** Odpoví na nové zprávy. Komu, to se zapíše předem, aby po pádu nedostal odpověď dvakrát. */
  private async awayReply(ids: string[]) {
    for (const id of ids) {
      const m = this.message(id), a = this.away
      if (!m || !this.live || !awayFits(a, m) || a.known && !this.person(m.fromAddress)) continue
      const who = m.fromAddress.toLowerCase(), told = (t: Record<string, number>) => this.putOption('away', { ...this.away, told: t })
      told({ ...a.told, [who]: Date.now() }); await this.syncState(true)
      try {
        const r = await this.backend!.call<{ sent: boolean }>('mail.away', { id, subject: a.subject.trim() || AWAY.subject, text: a.text })
        if (!r.sent) { const { [who]: _, ...rest } = this.away.told; told(rest) }
      } catch (e) { if (e instanceof SignedOut) return this.problem(e); this.toast(`Automatická odpověď pro ${who} neodešla: ${say(e)}`) }
    }
  }

  // Podepsané a šifrované zprávy
  async loadKeys() { if (this.live) { this.keys = await this.backend!.call<CryptKey[]>('crypt.list'); this.set({}) } }
  /** Zpráva po rozbalení: skutečný předmět a přílohy. */
  readable(m: Message): Message { const o = this.opened.get(m.id); return o?.files ? { ...m, subject: o.subject || m.subject, attachments: o.files, opened: true } : m }
  /** Rozbalí zprávu, pokud vypadá jako podepsaná nebo šifrovaná. */
  async openMail(m: Message, text: string) {
    if (!this.live || !this.opt('crypt') || this.opened.get(m.id) || !/-----BEGIN PGP/.test(text) && !m.attachments.some(a => /\.(p7[msc]|asc|pgp|gpg|sig)$|^priloha-\d+$/i.test(a.name))) return
    const o = await this.backend!.call<Opened | null>('mail.open', { id: m.id }).catch((e): Opened => ({ error: say(e) }))
    // Co se nepovedlo, zkusí se při dalším otevření znovu, třeba už s klíčem.
    if (!o?.error) this.opened.set(m.id, o)
    return o ?? undefined
  }
  /** Přidá klíč ze souboru. Vrátí `false`, když je potřeba heslo. */
  async addKey(data: string, password?: string) {
    const r = await this.backend!.call<{ locked?: boolean; added?: string[] }>('crypt.import', { data, password })
    if (r.locked) return false
    this.opened.clear(); await this.loadKeys()
    this.toast(`Klíč přidaný: ${[...new Set(r.added)].join(', ')}`)
    return true
  }
  /** Jakým způsobem zpráva odejde a co jí chybí. */
  cryptWay(m: Message): { kind: CryptKey['kind']; sign: boolean; encrypt: boolean; problem?: string } | undefined {
    const encrypt = !!m.encrypt, sign = m.sign ?? (this.opt('crypt') && this.opt('cryptSign'))
    if (!encrypt && !sign) return
    if (!this.opt('crypt')) return encrypt || m.sign ? { kind: 'pgp', sign, encrypt, problem: 'Šifrování je vypnuté v nastavení na stránce Doplňky.' } : undefined
    const me = this.account(m.accountId)?.address.toLowerCase() ?? '', good = (k: CryptKey) => !k.expires || k.expires > Date.now()
    const has = (kind: string, address: string, own?: boolean) => this.keys.some(k => k.kind === kind && k.address === address && good(k) && (!own || k.own))
    const people = [...new Set([m.to, m.cc, m.bcc ?? ''].flatMap(splitList).map(x => bare(x).toLowerCase()))].filter(x => x !== me)
    const ways = (['pgp', 'smime'] as const).filter(kind => has(kind, me, true)).map(kind => ({ kind, missing: people.filter(p => !has(kind, p)) }))
    if (!ways.length) return m.encrypt || m.sign ? { kind: 'pgp', sign, encrypt, problem: `Účet ${me} nemá vlastní klíč. Přidáš ho v nastavení na stránce Doplňky.` } : undefined
    // Podpis S/MIME ukážou i Outlook a Apple Mail, šifrovat jde tím, na co mají klíč všichni.
    const best = ways.sort((a, b) => a.missing.length - b.missing.length || (encrypt ? 0 : a.kind === 'smime' ? -1 : 1))[0]
    if (!encrypt) return { kind: best.kind, sign, encrypt }
    const hidden = splitList(m.bcc ?? '').some(x => bare(x).toLowerCase() !== me)
    return { kind: best.kind, sign, encrypt, problem: hidden ? 'Šifrovanou zprávu nejde poslat skrytým příjemcům.' : best.missing.length ? `Chybí klíč pro: ${best.missing.join(', ')}` : undefined }
  }

  // Soubory se zprávami
  async exportMail(ids: string[]) {
    let last: { name: string; path?: string } | undefined, n = 0
    try { for (const id of ids) { if (ids.length > 3) this.toast(`Ukládám zprávy: ${n + 1} z ${ids.length}`); last = await this.backend!.saveMessage!(id); n++ } }
    catch (e) { return this.toast(`${n ? `Uloženo zpráv: ${n}. ` : ''}Další uložit nešlo: ${say(e)}`) }
    if (last) this.toast(n === 1 ? `Uloženo do Stažených: ${last.name}` : `Uloženo do Stažených, zpráv: ${n}`, undefined, last.path && this.backend?.reveal ? { label: 'Ukázat', run: () => this.backend!.reveal!(last!.path!) } : undefined)
  }
  /** Nahraje soubory .eml a .mbox do složky na serveru. */
  async importMail(files: { data: Uint8Array }[], account: string, folder: string, step: (done: number, all: number) => void) {
    const list = files.flatMap(f => splitMail(f.data)), sum = { added: 0, same: 0, bad: 0 }; let done = 0
    step(0, list.length)
    for (const part of batches(list)) {
      const r = await this.backend!.call<typeof sum>('mail.import', { account, folder, messages: part.map(base64) })
      sum.added += r.added; sum.same += r.same; sum.bad += r.bad; done += part.length; step(done, list.length)
    }
    if (sum.added) void this.sync(true)
    return sum
  }
  open(id: string) {
    const m = this.message(id)
    if (!m) return this.toast(id.startsWith('m:') ? 'Zpráva v tomto počítači zatím není stažená.' : 'Původní zpráva už neexistuje.')
    this.set({ section: 'mail', search: '', filter: 'all', view: m.snoozedUntil ? 'snoozed' : `folder:${m.accountId}:${m.folder}`, event: undefined })
    this.select(id)
  }
}
