import type { Option } from './options'
export type Role = 'inbox' | 'sent' | 'drafts' | 'archive' | 'spam' | 'trash'
/** Role, nebo `x:<název na serveru>` u vlastní složky. */
export type Folder = string
export interface FolderInfo { accountId: string; key: Folder; title: string; more: boolean }
export const FOLDERS: Record<Role, string> = {
  inbox: 'Doručená pošta', sent: 'Odeslané', drafts: 'Koncepty',
  archive: 'Archiv', spam: 'Nevyžádaná pošta', trash: 'Koš',
}
export interface Account { id: string; name: string; fullName?: string; address: string; color: string; signature?: string; clientId?: string }
/** `html` je vždy vyčištěné rozhraním. */
export interface Signature { id: string; name: string; html: string }
export interface Template { id: string; title: string; text: string }
export interface OutFile { name: string; size: number; data: string }
export interface Label { id: string; name: string; color: string }
export interface Attachment { name: string; size: string; index?: number }
export interface Contact { address: string; name: string }
/** Uložený kontakt; adresy jsou malými písmeny. */
export interface Person { id: string; name: string; emails: string[]; phone?: string; company?: string; note?: string }
/** Odeslaná zpráva, u které čekáme na odpověď. */
export interface Watch { id: string; accountId: string; thread: string; subject: string; to: string; sent: number; until: number; due?: boolean }
export interface Message {
  id: string; accountId: string; folder: Folder
  fromName: string; fromAddress: string; to: string; cc: string
  subject: string; body: string; date: number
  unread: boolean; flagged: boolean; pinned: boolean
  snoozedUntil?: number
  /** Kdy se odložená zpráva vrátila; řadí ji zpět nahoru. */
  returnedAt?: number
  labelIds: string[]; attachments: Attachment[]
  /** Jen u konceptů: na co odpovídáme nebo co přeposíláme. */
  replyTo?: string; forwardOf?: string; bcc?: string; html?: string; quoteText?: string
  /** Kdy má koncept sám odejít, a jména příloh, bez kterých odejít nesmí. */
  sendAt?: number; fileNames?: string[]
  /** Po kolika dnech bez odpovědi se připomenout. */
  watchDays?: number
  /** Společný identifikátor konverzace. */
  thread?: string
}
export interface Rule {
  id: string; name: string; enabled: boolean
  field: 'sender' | 'subject' | 'body'; contains: string
  labelId?: string
  /** Role, nebo `<účet>|<složka>` u vlastní složky. */
  moveTo?: Folder; markRead: boolean; flag: boolean
}
export interface CalendarEvent {
  id: string; title: string; start: number; end: number; notes: string; color: string; messageId?: string
  allDay?: boolean; repeat?: 'day' | 'week' | 'month' | 'year'; until?: number
  /** Kolik minut předem upozornit. */
  remind?: number
}
export interface Task { id: string; title: string; due?: number; done: boolean; messageId?: string }
export interface MailData {
  accounts: Account[]; messages: Message[]; labels: Label[]; rules: Rule[]
  events: CalendarEvent[]; tasks: Task[]; arrivals: number; folders?: FolderInfo[]
  signatures?: Signature[]; templates?: Template[]; options?: Option[]; people?: Person[]; watches?: Watch[]
}
/** all | unread | flagged | snoozed | waiting | folder:<účet>:<složka> | label:<id> */
export type View = string
export type Filter = 'all' | 'unread' | 'flagged' | 'attachments'
/** Bez crypto.randomUUID, které WebKit na starším macOS nemá. */
export const uid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
