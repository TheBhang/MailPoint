// Nastavení ve skutečném okně: velikost, záloha a příloha konceptu po novém spuštění. Pouští se dvakrát po sobě.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke, say = (name, value) => invoke('test_report', { name, value: value ?? null, hide: false }), wait = ms => new Promise(r => setTimeout(r, ms))
  const one = q => document.querySelector(q), all = q => [...document.querySelectorAll(q)], button = t => all('button').find(b => b.innerText.trim() === t || b.getAttribute('aria-label') === t)
  const fill = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
  const key = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, metaKey: true, ctrlKey: true, bubbles: true }))
  addEventListener('error', e => say('CHYBA', e.message)); addEventListener('unhandledrejection', e => say('CHYBA', String(e.reason?.message ?? e.reason)))
  try {
    if (!localStorage.getItem('zkouska')) {
      const w = innerWidth; key('+'); await wait(600); say('zvetseni', [w, innerWidth]); key('0'); await wait(600); say('zpet', innerWidth)
      key(','); await wait(400); all('.settings nav button').find(b => b.innerText.trim() === 'Záloha nastavení').click(); await wait(300)
      button('Uložit zálohu').click(); await wait(900); say('zaloha', one('.toast')?.innerText); button('Zavřít nastavení').click(); await wait(200)
      button('Nový').click(); await wait(500); fill(one('.compose .address input'), 'petr@b.example'); fill(all('.inner>label input').at(-1), 'Po restartu')
      const f = one('.compose footer input[type=file]'), d = new DataTransfer(); d.items.add(new File(['ahoj'], 'restart.txt')); f.files = d.files; f.dispatchEvent(new Event('change', { bubbles: true })); await wait(400)
      button('Odeslat později').click(); await wait(200); button('Vlastní čas…').click(); await wait(200)
      const min = 60000, at = Math.ceil((Date.now() + 5000) / min) * min
      fill(one('.modal input[type=datetime-local]'), new Date(at - new Date().getTimezoneOffset() * min).toISOString().slice(0, 16)); await wait(100); button('Naplánovat').click(); await wait(1500)
      say('naplanovano', one('.toast')?.innerText); localStorage.setItem('zkouska', String(at))
    } else {
      const at = +localStorage.getItem('zkouska'); localStorage.removeItem('zkouska'); one('.side[title=Koncepty]').click(); await wait(300); say('po spusteni', one('.row')?.innerText ?? 'uz odeslano')
      while (Date.now() < at + 20000 && one('.row')) await wait(500)
      say('odeslano', [!one('.row'), one('.toast')?.innerText])
    }
    say('HOTOVO')
  } catch (e) { say('CHYBA', e.message) }
})()
