import type { Look } from './theme'
/** Volby, které mění chování. Ukládají se jen odchylky od výchozích hodnot. */
export const OPTIONS = {
  // Obecné
  start: 'all' as 'all' | 'unread' | 'calendar' | 'tasks', syncMinutes: 2, hotkeys: true, askTrash: false, updates: true, background: true,
  // Seznam a vzhled
  density: 'normal' as 'compact' | 'normal' | 'spacious', avatars: true, snippets: false, zoom: 100,
  // Čtení
  markRead: 0 as number, after: 'next' as 'next' | 'prev' | 'list', images: 'ask' as 'ask' | 'always', plain: false, chips: true, readSize: 14,
  // Psaní
  font: 'system' as keyof typeof FONTS, fontSize: 14, ownWindow: true, controls: 'large' as 'normal' | 'large', undoSeconds: 5, warnSubject: true, warnFiles: true, quote: true, defaultAccount: '', bccSelf: false, spell: true,
  // Oznámení
  badge: true, notifySubject: true, quiet: false, quietFrom: '22:00', quietTo: '07:00',
  // Kalendář
  calendarView: 'month' as 'month' | 'week' | 'day', sunday: false, eventMinutes: 60, eventRemind: 15 as number, eventColor: '#2bb3a3',
  // Kam na server se ukládají nové položky; prázdné je první možnost, 'local' jen tento počítač.
  newCalendar: '', newBook: '', newTasks: '',
  // Doplňky, bez zapnutí se nikde neukazují
  mailFiles: false, davTasks: false, crypt: false, cryptSign: false,
}
export type Options = typeof OPTIONS
export interface Option { id: string; value: unknown }
export const FONTS = {
  system: { name: 'Systémové', css: "-apple-system,'Segoe UI',Arial,sans-serif" }, arial: { name: 'Arial', css: 'Arial,Helvetica,sans-serif' }, verdana: { name: 'Verdana', css: 'Verdana,Geneva,sans-serif' },
  georgia: { name: 'Georgia', css: "Georgia,'Times New Roman',serif" }, times: { name: 'Times New Roman', css: "'Times New Roman',Times,serif" }, mono: { name: 'Strojové', css: "Menlo,Consolas,'Courier New',monospace" },
}
export const ROWS: Record<Options['density'], Record<Look, number>> = {
  compact: { classic: 40, clean: 66, tech: 20, focus: 40 }, normal: { classic: 48, clean: 76, tech: 24, focus: 50 }, spacious: { classic: 58, clean: 88, tech: 30, focus: 60 },
}
/** Tichý čas může přecházet přes půlnoc. */
export function quietNow(o: Pick<Options, 'quiet' | 'quietFrom' | 'quietTo'>, d = new Date()) {
  if (!o.quiet) return false
  const min = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0) }, now = d.getHours() * 60 + d.getMinutes(), a = min(o.quietFrom), b = min(o.quietTo)
  return a <= b ? now >= a && now < b : now >= a || now < b
}
