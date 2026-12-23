// Nastavení ve skutečném okně: velikost, záloha a příloha konceptu po novém spuštění. Pouští se dvakrát po sobě.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke, say = (name, value) => invoke('test_report', { name, value: value ?? null, hide: false }), wait = ms => new Promise(r => setTimeout(r, ms))
  const one = q => document.querySelector(q), all = q => [...document.querySelectorAll(q)], button = t => all('button').find(b => b.innerText.trim() === t || b.getAttribute('aria-label') === t)
  const fill = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
  const key = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, metaKey: true, ctrlKey: true, bubbles: true }))
  addEventListener('error', e => say('CHYBA', e.message)); addEventListener('unhandledrejection', e => say('CHYBA', String(e.reason?.message ?? e.reason)))
  for (const type of ['click', 'keydown']) addEventListener(type, e => e.isTrusted && say('ZASAH CLOVEKA', [type, e.target.className]), true)
  try {
    if (location.search.includes('draft=')) {
      if (localStorage.getItem('zkouska')) return
      await wait(500); say('okno', [document.documentElement.dataset.look, innerWidth, !!one('.solo .compose')])
      fill(one('.compose .address input'), 'petr@b.example'); fill(all('.inner>label input').at(-1), 'Po restartu')
      const box = one('.compose .editor'); box.insertAdjacentHTML('afterbegin', '<div>Dobrý den, <b>posílam</b> smlovuu ktera je z minule schuzky, pan Novak xqzw.</div>'); box.dispatchEvent(new Event('input', { bubbles: true })); await wait(200)
      const ai = async label => { button('Opravit nebo upravit text').click(); await wait(200); all('.menu button').find(b => b.innerText.includes(label)).click(); for (let i = 0; i < 60 && !one('.ai .out') && !one('.ai .error'); i++) await wait(100) }
      await ai('Opravit'); say('oprava', [one('.ai').innerText, all('.ai mark').map(x => x.innerText), all('.ai .unsure').map(x => x.innerText)]); one('.ai .unsure').click(); await wait(200); say('navrhy', all('.menu button').map(x => x.innerText)); all('.menu button')[0].click(); await wait(200); button('Použít').click(); await wait(300); say('po oprave', box.innerHTML)
      button('Opravit nebo upravit text').click(); await wait(200); const offers = all('.menu button').map(b => b.innerText.trim()); say('nabidka', offers); document.querySelector('.backdrop').click(); await wait(200)
      if (offers.includes('Přeložit do angličtiny')) {
        const out = async () => { for (let i = 0; i < 60 && (!one('.ai .out') || one('.ai [role=status]')); i++) await wait(100); return one('.ai .out')?.innerText }
        await ai('Přeložit do angličtiny'); say('s modelem preklad', await out()); button('Zrušit').click(); await wait(200)
        await ai('Prodloužit'); const rules = one('.ai .out').innerText; button('Zkusit s AI').click(); await wait(200); say('s modelem prodlouzeni', [rules !== await out(), one('.ai .out').innerText]); button('Zrušit').click(); await wait(200)
        await (async () => { button('Opravit nebo upravit text').click(); await wait(200); all('.menu button').at(-1).click(); await wait(200) })(); fill(one('.ai form input'), 'poděkuj'); await wait(100); button('Napsat').click(); await wait(200); say('s modelem zadani', await out()); button('Zrušit').click(); await wait(200)
      }
      await ai('Prodloužit'); button('Použít').click(); await wait(300); say('po prodlouzeni', box.innerHTML); one('.toast button').click(); await wait(300); say('zpet', box.innerHTML)
      const f = one('.compose input[data-files]'), d = new DataTransfer(); d.items.add(new File(['ahoj'], 'restart.txt')); f.files = d.files; f.dispatchEvent(new Event('change', { bubbles: true })); await wait(400)
      button('Odeslat později').click(); await wait(200); button('Vlastní čas…').click(); await wait(200)
      const min = 60000, at = Math.ceil((Date.now() + 8000) / min) * min
      fill(one('.modal input[type=datetime-local]'), new Date(at - new Date().getTimezoneOffset() * min).toISOString().slice(0, 16)); await wait(100); localStorage.setItem('zkouska', String(at)); button('Naplánovat').click()
      return
    }
    if (!localStorage.getItem('zkouska')) {
      const w = innerWidth; key('+'); await wait(600); say('zvetseni', [w, innerWidth]); key('0'); await wait(600); say('zpet', innerWidth)
      key(','); await wait(400); all('.settings nav button').find(b => b.innerText.trim() === 'Záloha nastavení').click(); await wait(300)
      button('Uložit zálohu').click(); await wait(900); say('zaloha', one('.toast')?.innerText); button('Zavřít nastavení').click(); await wait(200)
      button('Nový').click(); for (let i = 0; i < 300 && !one('.toast')?.innerText.includes('Odejde'); i++) await wait(100)
      say('naplanovano', [one('.toast')?.innerText, !!one('.compose')])
    } else {
      const at = +localStorage.getItem('zkouska'); localStorage.removeItem('zkouska'); one('.side[title=Koncepty]').click(); await wait(300); say('po spusteni', one('.row')?.innerText ?? 'uz odeslano')
      while (Date.now() < at + 20000 && one('.row')) await wait(500)
      await wait(1500); say('odeslano', [!one('.row'), one('.toast')?.innerText])
    }
    say('HOTOVO')
  } catch (e) { say('CHYBA', e.message) }
})()
