// Krátká zkouška ladicího sestavení na ukázkových datech: seznam, čtení a psaní.
(async () => {
  const say = (name, value) => window.__TAURI_INTERNALS__.invoke('test_report', { name, value: value ?? null, hide: false }), wait = ms => new Promise(r => setTimeout(r, ms))
  try {
    const wait0 = q => new Promise((ok, no) => { let n = 0; const t = setInterval(() => { const e = document.querySelector(q); if (e) { clearInterval(t); ok(e) } else if (++n > 80) { clearInterval(t); no(Error('chybí ' + q)) } }, 100) })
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
    say('HOTOVO')
  } catch (e) { say('CHYBA', e.message) }
})()
