// Zkouška hotového okna: skutečný WebKit, příkazy Tauri i motor. Spouští se jen v ladicím sestavení přes MP_TEST_JS.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const say = (name, value, hide = false) => invoke('test_report', { name, value: value ?? null, hide })
  const one = q => document.querySelector(q), all = q => [...document.querySelectorAll(q)], wait = ms => new Promise(r => setTimeout(r, ms))
  const until = async f => { for (let i = 0; i < 150; i++) { const v = f(); if (v) return v; await wait(100) } throw Error('čekání: ' + f) }
  const row = t => all('.row').find(r => r.innerText.includes(t)), button = t => all('button').find(b => b.innerText.trim() === t || b.getAttribute('aria-label') === t)
  const fill = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
  addEventListener('error', e => say('CHYBA', e.message)); addEventListener('unhandledrejection', e => say('CHYBA', String(e.reason?.message ?? e.reason)))
  try {
    await until(() => row('Newsletter')); row('Newsletter').click()
    const frame = await until(() => one('iframe.html')?.contentDocument?.querySelector('h1') && one('iframe.html'))
    await wait(500)
    const inside = frame.contentDocument
    say('html', { barva: frame.contentWindow.getComputedStyle(inside.querySelector('h1')).color, vyska: frame.offsetHeight, titulek: document.title, cizi: inside.querySelector('img[src^=https]').naturalWidth, vlastni: inside.querySelector('img[src^=data]').naturalWidth })
    // Psaní v samostatném okně zkouší smoke.js; tady se píše v hlavním.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, ctrlKey: true, bubbles: true }))
    ;(await until(() => all('.settings nav button').find(b => b.innerText.includes('Psaní')))).click()
    ;(await until(() => all('.set').find(x => x.innerText.includes('Psát v samostatném okně')))).querySelector('input,button').click()
    await wait(300); button('Zavřít nastavení').click(); await wait(300)
    button('Odpovědět').click()
    const ed = await until(() => one('.editor')); ed.focus()
    document.execCommand('insertText', false, 'Z aplikace '); button('Tučně').click(); document.execCommand('insertText', false, 'tučně')
    await wait(200); say('editor', ed.innerHTML.slice(0, 200))
    button('Odeslat').click(); await until(() => one('.toast')?.innerText.includes('Odesláno')); say('odeslano', true)
    fill(one('.search input'), 'tajemstvi-xyz'); await wait(500); say('hledani', one('.empty')?.innerText); fill(one('.search input'), '')
    const list = await invoke('call', { method: 'mail.list', params: {} }), pdf = list.find(m => m.subject === 'Smlouva')
    say('priloha', await invoke('save_attachment', { id: pdf.id, index: pdf.attachments[0].index }))
    // Kontakty a kalendář: načtení souborů, týden, přetažení události.
    const drop = async (q, name, text) => { const i = await until(() => one(q)), d = new DataTransfer(); d.items.add(new File([text], name)); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })) }
    button('Kontakty').click(); await drop('[data-contacts]', 'k.vcf', 'BEGIN:VCARD\nFN:Zkušební Osoba\nEMAIL:osoba@b.example\nEND:VCARD')
    ;(await until(() => all('.prow').find(x => x.innerText.includes('Zkušební Osoba')))).click(); say('kontakt', (await until(() => one('.phead'))).innerText)
    button('Kalendář').click(); (await until(() => button('Týden'))).click()
    const den = new Date(), d8 = `${den.getFullYear()}${String(den.getMonth() + 1).padStart(2, '0')}${String(den.getDate()).padStart(2, '0')}`
    await drop('.page input[type=file]', 'k.ics', `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:z\nSUMMARY:Zkouška\nDTSTART:${d8}T100000\nDTEND:${d8}T110000\nEND:VEVENT\nEND:VCALENDAR`)
    const ev = await until(() => all('.event.timed').find(x => x.innerText.includes('Zkouška'))), box = ev.getBoundingClientRect(), at = y => ({ bubbles: true, button: 0, pointerId: 1, clientX: box.x + 9, clientY: box.y + 9 + y })
    ev.setPointerCapture = () => {}
    ev.dispatchEvent(new PointerEvent('pointerdown', at(0))); dispatchEvent(new PointerEvent('pointermove', at(96))); dispatchEvent(new PointerEvent('pointerup', at(96)))
    say('presun', (await until(() => all('.event.timed').find(x => x.innerText.includes('12:00')))).innerText)
    button('Pošta').click(); await wait(300)
    say('odhlaseni', await invoke('call', { method: 'mail.unsubscribe', params: { id: list.find(m => m.subject === 'Newsletter').id } }))
    await invoke('badge', { count: 3 }); await invoke('badge', { count: 0 })
    say('cizi cesta', await invoke('reveal', { path: '/etc/passwd' }).then(() => 'POVOLENO', e => e))
    await say('schovat', null, true); await wait(1500); say('schovano', document.visibilityState)
    say('cekam na postu', all('.row').length)
    await until(() => row('Ve skrytem okne')); say('posta ve skrytem okne', true)
    await until(() => one('.compose .address input')?.value.includes('odkaz@b.example'))
    say('mailto', [one('.compose .address input').value, all('.inner>label input').at(-1).value, one('.editor').innerText.trim().slice(0, 40)])
    say('HOTOVO')
  } catch (e) { say('CHYBA', e.message) }
})()
