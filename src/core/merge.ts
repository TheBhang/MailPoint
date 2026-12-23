export type Doc = Record<string, { id: string }[]>
/** Trojcestné sloučení po položkách: moje změny mají přednost, ostatní se převezmou. */
export function merge(base: Doc, mine: Doc, theirs: Doc): Doc {
  const out: Doc = {}
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const index = (d: Doc) => new Map((d[key] ?? []).map(x => [x.id, x]))
    const b = index(base), m = index(mine), t = index(theirs)
    const same = (x?: object, y?: object) => JSON.stringify(x) === JSON.stringify(y)
    out[key] = [...new Set([...t.keys(), ...m.keys()])].flatMap(id => {
      const pick = same(m.get(id), b.get(id)) ? t.get(id) : m.get(id)
      return pick ? [pick] : []
    })
  }
  return out
}
