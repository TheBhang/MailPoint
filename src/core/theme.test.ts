import { expect, test } from 'vitest'
import { colorsOf, contrast, derive, LOOKS, PALETTES, POINT, readAppearance } from './theme'

test('text je čitelný v každé paletě i s krajními vlastními barvami', () => {
  const odd = ['#000000', '#ffffff', '#ffff00', '#0000ff', '#ff0000', '#777777'].map(x => ({ acc: x, tint: x }))
  for (const p of [...PALETTES, ...LOOKS.map(l => l.colors), ...odd]) for (const dark of [true, false]) {
    const v = derive(p, dark)
    for (const under of ['side', 'bg', 'panel', 'read', 'ctl', 'hover', 'on']) for (const ink of ['text', 'dim', 'ink', 'red'])
      expect(contrast(v[ink], v[under]), `${ink} na ${under}, ${p.acc}, ${dark ? 'tmavý' : 'světlý'}`).toBeGreaterThanOrEqual(4.5)
    expect(contrast(v.acctext, v.acc), `tlačítko ${p.acc}`).toBeGreaterThanOrEqual(4.5)
  }
})
test('nastavení se načte, starý světlý vzhled zůstane a nesmysl nevadí', () => {
  expect(colorsOf(readAppearance(null, 'light')).mode).toBe('light')
  expect(readAppearance('{"look":"tech","colors":{"tech":{"mode":"light","acc":"#112233","tint":"red"}}}')).toEqual({ look: 'tech', colors: {}, v: 2 })
  expect(readAppearance('{{').look).toBe('classic')
  expect(readAppearance('{"look":"x"}').look).toBe('classic')
})
test('barvy Point jsou výchozí a starší nastavení na ně přejde jen jednou', () => {
  for (const { id } of LOOKS) expect(colorsOf({ look: id, colors: {} })).toEqual({ mode: 'auto', ...POINT })
  const old = { look: 'clean', colors: { clean: { mode: 'light', acc: '#112233', tint: '#445566' } } }
  const now = readAppearance(JSON.stringify(old)); expect(now.look).toBe('clean'); expect(colorsOf(now)).toEqual({ mode: 'light', ...POINT })
  const own = { ...now, colors: { clean: { mode: 'dark', acc: '#112233', tint: '#445566' } } }
  expect(readAppearance(JSON.stringify(own))).toEqual(own)
  expect([derive(POINT, false).bg, derive(POINT, true).panel]).toEqual(['#f7f3ed', '#172438'])
})
