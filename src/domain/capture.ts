/**
 * From a raw capture to a title and a note. The inbox item is gone once it is clarified, so every
 * character of it has to be in one of the two. Shared by Clarify and the MCP tool inbox_clarify.
 */

export const TITLE_MAX = 140

/** At most `max` characters, cut between words and marked with "…"; one endless word is cut as it is. */
function cutTitle(line: string, max: number): string {
  if (line.length <= max) return line
  const head = line.slice(0, max)
  const space = head.search(/\s\S*$/)
  // the last word boundary, unless it leaves next to nothing (a long link after one word)
  const cut = space >= max / 3 ? head.slice(0, space) : head.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')
  return `${cut.trimEnd()}…`
}

/** First line = title, the rest = note. A first line too long for a title is cut and the whole text kept as the note. */
export function splitCapture(text: string): { title: string; note: string } {
  const all = text.trim()
  const end = all.indexOf('\n')
  const first = (end < 0 ? all : all.slice(0, end)).trimEnd()
  if (first.length > TITLE_MAX) return { title: cutTitle(first, TITLE_MAX), note: all }
  return { title: first, note: end < 0 ? '' : all.slice(end + 1).replace(/^(\s*\n)+/, '') }
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * The note for a record whose title or note no longer comes from the capture itself (an AI proposal,
 * a default title): the original wording is appended, unless title and note hold it already.
 */
export function withOriginal(original: string, titles: string[], note: string): string {
  const text = squash(original)
  if (squash([...titles, note].join('\n')).includes(text)) return note
  if (text.includes(squash(note))) return original.trim()
  return `${note.trimEnd()}\n\n${original.trim()}`
}
