export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const textToHtml = (s: string) => s.split('\n').map(l => `<div>${escapeHtml(l) || '<br>'}</div>`).join('')
export const signatureHtml = (s?: string) => s?.trim() ? `<div class="mp-signature">${textToHtml(s.trim())}</div>` : ''
