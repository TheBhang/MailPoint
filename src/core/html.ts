import type { Signature } from './types'
export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const textToHtml = (s: string) => s.split('\n').map(l => `<div>${escapeHtml(l) || '<br>'}</div>`).join('')
/** Prostý text z vlastního, už vyčištěného HTML. */
export const htmlToText = (h: string) => h.replace(/<(div|p|li)[^>]*><br\s*\/?><\/\1>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|h\d|tr)>(?!\s*$)/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim()
export const signatureHtml = (s?: Signature) => s && (htmlToText(s.html) || s.html.includes('<img')) ? `<div class="mp-signature">${s.html}</div>` : ''
