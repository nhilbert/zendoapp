/** Joining the texts of a note that was written in two places. Pure. */

/** Two texts for the same note become one. A text that is already part of the other is not repeated. */
export function joinNotes(a: string, b: string): string {
  const [x, y] = [a.trim(), b.trim()]
  if (!y || x.includes(y)) return a
  if (!x || y.includes(x)) return b
  return `${x}\n\n${y}`
}

/**
 * A note being typed (`mine`) whose stored text (`base`) was changed elsewhere (`theirs`) meanwhile: what each
 * side added is kept. Additions are fragments, so unlike in joinNotes one that merely occurs in the other text counts.
 */
export function mergeTyped(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine
  if (mine === base) return theirs
  if (mine.includes(theirs) || theirs.includes(mine)) return joinNotes(mine, theirs)
  const added = (text: string) => (base.trim() && text.startsWith(base) && /^[^\p{L}\p{N}]/u.test(text.slice(base.length)) ? text.slice(base.length).trimStart() : null)
  const [other, own] = [added(theirs), added(mine)]
  if (other !== null) return `${mine}\n\n${other}`
  if (own !== null) return `${theirs.trimEnd()}\n\n${own}`
  return joinNotes(mine, theirs)
}
