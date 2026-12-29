// Texty jsou v kódu česky. Tenhle modul je v něm najde a při sestavení obalí překladem ze slovníku.
import { parseAst } from 'vite'

const SKIP = new Set(['ImportDeclaration', 'ExportAllDeclaration', 'TSLiteralType', 'TSTypeAnnotation', 'TSTypeAliasDeclaration', 'TSInterfaceDeclaration', 'TSTypeParameterInstantiation'])
/** Najde texty v souboru: { key, attr, edits: [[od, do, náhrada]] }. Vložené hodnoty mají v klíči značky {0}, {1}… */
export function strings(code, file) {
  const out = [], T = '__t(', q = JSON.stringify
  const add = (node, key, edits, where) => out.push({ key, where, edits, start: node.start })
  const walk = (n, parent, field) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(x => walk(x, parent, field))
    if (!n.type || SKIP.has(n.type)) return
    if (n.type === 'Literal' && typeof n.value === 'string') {
      if (parent.type === 'Property' && field === 'key' && !parent.computed) return
      const jsx = parent.type === 'JSXAttribute'
      return add(n, n.value, [[n.start, n.end, `${jsx ? '{' : ''}${T}${q(n.value)})${jsx ? '}' : ''}`]], jsx ? `@${parent.name.name}` : 'text')
    }
    if (n.type === 'JSXText') {
      const key = n.value.trim(); if (!key) return
      const raw = code.slice(n.start, n.end), a = raw.length - raw.trimStart().length, b = raw.trimEnd().length
      return add(n, key.replace(/\s*\n\s*/g, ' '), [[n.start + a, n.start + b, `{${T}${q(key.replace(/\s*\n\s*/g, ' '))})}`]], 'jsx')
    }
    if (n.type === 'TemplateLiteral' && parent.type !== 'TaggedTemplateExpression' && n.quasis.some(x => /\p{L}/u.test(x.value.cooked ?? ''))) {
      const key = n.quasis.map((x, i) => x.value.cooked + (i < n.expressions.length ? `{${i}}` : '')).join('')
      const edits = []; let at = n.start
      n.expressions.forEach((e, i) => { edits.push([at, e.start, i ? '), (' : `${T}${q(key)}, (`]); at = e.end })
      edits.push([at, n.end, n.expressions.length ? '))' : `${T}${q(key)})`])
      add(n, key, edits, 'template')
    }
    for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') walk(n[k], n, k)
  }
  walk(parseAst(code, { lang: /x$/.test(file) ? 'tsx' : 'ts' }, file).body, {}, '')
  return out
}

/** Doplněk pro Vite: obalí jen texty, které slovník zná. */
export function translate(dict) {
  return {
    name: 'mailpoint-lang', enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]
      if (!/\/src\/.*\.tsx?$/.test(file) || /\.test\.ts$|\/core\/lang\.ts$/.test(file)) return
      const edits = strings(code, file).filter(s => Object.hasOwn(dict, s.key)).flatMap(s => s.edits).sort((a, b) => a[0] - b[0])
      if (!edits.length) return
      let out = '', at = 0
      for (const [a, b, text] of edits) { out += code.slice(at, a) + text; at = b }
      return { code: `import { t as __t } from '${file.slice(0, file.lastIndexOf('/src/'))}/src/core/lang.ts';${out}${code.slice(at)}`, map: null }
    },
  }
}
