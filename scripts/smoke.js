// Krátká zkouška ladicího sestavení na ukázkových datech: seznam, čtení a psaní.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke, say = (name, value) => window.__TAURI_INTERNALS__.invoke('test_report', { name, value: value ?? null, hide: false }), wait = ms => new Promise(r => setTimeout(r, ms))
  try {
    const wait0 = q => new Promise((ok, no) => { let n = 0; const t = setInterval(() => { const e = document.querySelector(q); if (e) { clearInterval(t); ok(e) } else if (++n > 80) { clearInterval(t); no(Error('chybí ' + q)) } }, 100) })
    if (location.search.includes('draft=')) {
      const t0 = Date.now(); await wait0('.solo .compose .editor'); await wait(200); say('okno pripraveno za ms', Date.now() - t0)
      say('okno', [!!document.querySelector('.solo .compose'), document.querySelector('.compose .editor')?.innerText, innerWidth])
      document.querySelector('.compose .editor').innerHTML = '<div>upraveno</div>'; document.querySelector('.compose .editor').dispatchEvent(new Event('input', { bubbles: true })); await wait(100)
      return invoke('test_report', { name: 'zavrit okno', value: null, hide: true })
    }
    ;(await wait0('.welcome .tour')).click(); await wait0('.row'); say('uvod', true)
    say('radku', document.querySelectorAll('.row').length)
    document.querySelector('.row').click(); await wait(500); say('zprava', document.querySelector('article').innerText.length)
    document.querySelector('[aria-label="Odpovědět"]').click(); await wait(500)
    document.querySelector('.editor').focus(); document.execCommand('insertText', false, 'Zkouška'); say('editor', document.querySelector('.editor').innerText.trim())
    const keys = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: true, bubbles: true }))
    for (const n of ['Čistý', 'Technický', 'Soustředěný', 'Klasický']) {
      keys('k'); await wait(300); [...document.querySelectorAll('.targets button')].find(b => b.innerText.startsWith('Motiv: ' + n)).click(); await wait(300)
      say('motiv', [document.documentElement.dataset.look, document.querySelectorAll('.row').length, !!document.querySelector('article'), getComputedStyle(document.body).backgroundColor])
    }
    keys(','); await wait(400); const pages = document.querySelectorAll('.settings nav button').length, empty = []
    for (let i = 0; i < pages; i++) { const b = document.querySelectorAll('.settings nav button')[i]; b.click(); await wait(150); const p = document.querySelector('.pagebody'); if (!p?.innerText.trim() || p.scrollWidth > p.clientWidth + 1) empty.push(b.innerText) }
    say('nastaveni', [pages, empty]); document.querySelector('[aria-label="Zavřít nastavení"]').click(); await wait(200)
    say('ucty', await window.__TAURI_INTERNALS__.invoke('call', { method: 'accounts.list', params: {} }))
    const { rev } = await invoke('call', { method: 'state.get', params: {} })
    await invoke('call', { method: 'state.put', params: { rev, state: { drafts: [{ id: 'zkouska', accountId: 'a', folder: 'drafts', fromName: '', fromAddress: '', to: 'a@b.example', cc: '', subject: 'Okno', body: 'ahoj', html: '<div>ahoj</div>', date: 1, unread: false, flagged: false, pinned: false, labelIds: [], attachments: [] }] } } })
    await invoke('open_draft', { id: 'zkouska' })
    let text; for (let i = 0; i < 170 && text !== 'upraveno'; i++) { await wait(150); text = (await invoke('call', { method: 'state.get', params: {} })).state.drafts[0].body.trim() }
    say('koncept po zavreni', text); if (text !== 'upraveno') throw Error('okno psaní neuložilo text')
    const win = navigator.userAgent.includes('Windows')
    if (win) {
      const run = [await invoke('autostart', { on: true }), await invoke('autostart', { on: false })]; say('po startu', run); if (String(run) !== 'true,false') throw Error('spouštění po startu nejde přepnout')
      await invoke('test_report', { name: 'schovat okno', value: null, hide: true }); await wait(1500); say('bezi na pozadi', (await invoke('call', { method: 'accounts.list', params: {} })).length)
      await invoke('show_main'); await invoke('set_background', { on: false })
    }
    say('HOTOVO')
    if (win) { await wait(500); invoke('test_report', { name: 'zavrit aplikaci', value: null, hide: true }) }
  } catch (e) { say('CHYBA', e.message) }
})()
