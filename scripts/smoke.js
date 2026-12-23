// Krátká zkouška ladicího sestavení na ukázkových datech: seznam, čtení a psaní.
(async () => {
  const say = (name, value) => window.__TAURI_INTERNALS__.invoke('test_report', { name, value: value ?? null, hide: false }), wait = ms => new Promise(r => setTimeout(r, ms))
  try {
    say('radku', document.querySelectorAll('.row').length)
    document.querySelector('.row').click(); await wait(500); say('zprava', document.querySelector('article').innerText.length)
    document.querySelector('[aria-label="Odpovědět"]').click(); await wait(500)
    document.querySelector('.editor').focus(); document.execCommand('insertText', false, 'Zkouška'); say('editor', document.querySelector('.editor').innerText.trim())
    say('ucty', await window.__TAURI_INTERNALS__.invoke('call', { method: 'accounts.list', params: {} }))
    say('HOTOVO')
  } catch (e) { say('CHYBA', e.message) }
})()
