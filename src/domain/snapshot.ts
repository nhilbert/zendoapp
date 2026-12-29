import type { ISODate, Review, Settings } from './types.ts'
import { COLLECTIONS, type Collection, checkRecord, checkSettings } from './schema.ts'
import { STORE_VERSION, migratePersisted } from './migrations.ts'
import { type Rec, recordLabel, sameValue } from './merge.ts'

/**
 * Rules over the whole data set, shared by the browser (import, first contact) and the server (replacing
 * everything, repair at start): is this a Zendo export, what do two sides hold differently, and what has to
 * be put right between records – links to projects that are gone, two notes for the same day.
 * Pure: they return new objects and keep unchanged records as they are.
 */

export type Lists = Record<Collection, Rec[]>

/** One note per day or week: its id says which, so two devices that begin the same one mean the same record. */
export const reviewId = (kind: Review['kind'], date: ISODate): string => `${kind}:${date}`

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

/** Several records for the same day or week as one, under its fixed id; the text written first comes first. */
export function joinReviews(reviews: Rec[]): Rec {
  const [first, ...rest] = [...reviews].sort((a, b) => (String(a.updatedAt) < String(b.updatedAt) ? -1 : 1))
  const id = reviewId(first.kind as Review['kind'], String(first.date))
  return rest.reduce<Rec>((acc, r) => ({ ...acc, ...r, id, notes: joinNotes(String(acc.notes ?? ''), String(r.notes ?? '')) }), { ...first, id })
}

export interface Detached {
  collection: 'tasks' | 'events'
  id: string
  label: string
  projectId: string
}

/**
 * Tasks and meetings of a project that does not exist (any more) become ones without a project – no page would
 * show them otherwise –, its plan blocks go, and there is one review per day or week.
 */
export function reconcile(data: Lists): { data: Lists; detached: Detached[]; removedBlocks: number; joinedReviews: number } {
  const known = new Set(data.projects.map((p) => p.id))
  const lost = (r: Rec) => typeof r.projectId === 'string' && !known.has(r.projectId)
  const detached: Detached[] = []
  const detach = (collection: 'tasks' | 'events') =>
    data[collection].map((r) => {
      if (!lost(r)) return r
      detached.push({ collection, id: r.id, label: recordLabel(r), projectId: r.projectId as string })
      return { ...r, projectId: null }
    })
  const blocks = data.blocks.filter((b) => !lost(b))
  const sameDay = new Map<string, Rec[]>()
  for (const r of data.reviews) {
    const key = reviewId(r.kind as Review['kind'], String(r.date))
    sameDay.set(key, [...(sameDay.get(key) ?? []), r])
  }
  const reviews = [...sameDay].map(([key, rs]) => (rs.length === 1 && rs[0].id === key ? rs[0] : joinReviews(rs)))
  return {
    data: { ...data, tasks: detach('tasks'), events: detach('events'), blocks, reviews },
    detached,
    removedBlocks: data.blocks.length - blocks.length,
    joinedReviews: data.reviews.length - reviews.length,
  }
}

/** Everything Zendo stores, as exported to JSON and sent to replace the server's data. */
export interface CheckedSnapshot extends Lists {
  version: number
  exportedAt?: string
  settings: Partial<Settings> | null
}

export interface Unusable {
  collection: Collection | 'settings'
  id: string
  label: string
  fields: string[]
  record: unknown
}

export type SnapshotProblem = 'not_a_snapshot' | 'newer_version' | 'duplicate_ids' | 'invalid_records'

/**
 * Reads an export of this or an earlier version: brought to the current shape, every record checked.
 * unusable lists what cannot be stored (problem invalid_records); the snapshot then holds the rest, for
 * callers that set those aside instead of refusing.
 */
export function readSnapshot(raw: unknown): { problem?: SnapshotProblem; snapshot?: CheckedSnapshot; unusable: Unusable[] } {
  const no = (problem: SnapshotProblem) => ({ problem, unusable: [] })
  if (!raw || typeof raw !== 'object') return no('not_a_snapshot')
  const o = raw as Record<string, unknown>
  // A missing list must not read as an empty one: this replaces everything. Exports from before reviews existed lack them.
  if (!COLLECTIONS.every((c) => Array.isArray(o[c]) || (c === 'reviews' && o[c] === undefined))) return no('not_a_snapshot')
  if (o.version !== undefined && typeof o.version !== 'number') return no('not_a_snapshot')
  if (o.settings !== undefined && o.settings !== null && typeof o.settings !== 'object') return no('not_a_snapshot')
  const version = (o.version as number | undefined) ?? 1
  if (version > STORE_VERSION) return no('newer_version')
  // Old shapes are migrated first; what is not even an object could not be.
  const objects = Object.fromEntries(COLLECTIONS.map((c) => [c, ((o[c] ?? []) as unknown[]).map((r) => (r && typeof r === 'object' ? r : {}))]))
  const migrated = migratePersisted({ ...objects, settings: (o.settings ?? undefined) as Partial<Settings> | undefined }, version) as unknown as Record<string, unknown>
  const unusable: Unusable[] = []
  let duplicates = false
  const lists = {} as Lists
  for (const c of COLLECTIONS) {
    const seen = new Set<string>()
    lists[c] = []
    for (const r of migrated[c] as unknown[]) {
      const checked = checkRecord(c, r)
      if (!checked.ok) {
        const id = String((r as Rec).id ?? '')
        unusable.push({ collection: c, id, label: recordLabel({ ...(r as Rec), id }), fields: checked.fields, record: r })
        continue
      }
      if (seen.has(checked.record.id)) duplicates = true
      seen.add(checked.record.id)
      lists[c].push(checked.record)
    }
  }
  let settings: Partial<Settings> | null = null
  if (migrated.settings) {
    const checked = checkSettings(migrated.settings as Record<string, unknown>)
    settings = checked.settings as Partial<Settings>
    for (const key of checked.invalid) unusable.push({ collection: 'settings', id: key, label: key, fields: [key], record: { [key]: (migrated.settings as Record<string, unknown>)[key] } })
  }
  const snapshot: CheckedSnapshot = { version: STORE_VERSION, ...(typeof o.exportedAt === 'string' ? { exportedAt: o.exportedAt } : {}), ...lists, settings }
  const problem = duplicates ? 'duplicate_ids' : unusable.length ? 'invalid_records' : undefined
  return { problem, snapshot, unusable }
}

/** Lists compared between two sides. Calendar events are left out: the server re-imports them. */
const COMPARED = ['projects', 'tasks', 'inbox', 'blocks', 'reviews'] as const
/** Of these, the ones with random ids and a name to show. */
const NAMED = ['projects', 'tasks', 'inbox'] as const

/** Do both hold the same records with the same content? */
export function sameContent(a: Lists, b: Lists): boolean {
  const byId = (xs: Rec[]) => [...xs].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
  return COMPARED.every((c) => sameValue(byId(a[c]), byId(b[c])))
}

/** Is there any record both know? Ids are random, so then one side's data comes from the other. */
export function sharesHistory(a: Lists, b: Lists): boolean {
  return [...NAMED, 'blocks' as const, 'events' as const].some((c) => {
    const ids = new Set(a[c].map((r) => r.id))
    return b[c].some((r) => ids.has(r.id))
  })
}

export interface TitleList {
  /** the first few */
  titles: string[]
  /** the first few that are not private, for while private items are hidden */
  publicTitles: string[]
  count: number
}

/** What a person needs to choose between two sides: which projects, tasks and inbox items only one has or both have differently. */
export function compareSides(browser: Lists, server: Lists, limit = 5): { onlyBrowser: TitleList; onlyServer: TitleList; different: TitleList } {
  const found = { onlyBrowser: [] as Rec[], onlyServer: [] as Rec[], different: [] as Rec[] }
  for (const c of NAMED) {
    const there = new Map(server[c].map((r) => [r.id, r]))
    for (const r of browser[c]) {
      const other = there.get(r.id)
      if (!other) found.onlyBrowser.push(r)
      else if (!sameValue(r, other)) found.different.push(r)
      there.delete(r.id)
    }
    found.onlyServer.push(...there.values())
  }
  const privateProjects = new Set([...browser.projects, ...server.projects].filter((p) => p.private).map((p) => p.id))
  const list = (rs: Rec[]): TitleList => ({
    titles: rs.slice(0, limit).map(recordLabel),
    publicTitles: rs.filter((r) => !r.private && !privateProjects.has(String(r.projectId ?? ''))).slice(0, limit).map(recordLabel),
    count: rs.length,
  })
  return { onlyBrowser: list(found.onlyBrowser), onlyServer: list(found.onlyServer), different: list(found.different) }
}

/** When this side was last changed by hand, as far as its records say. */
export function lastChangeOf(data: Lists): string | null {
  let last = ''
  for (const c of COMPARED) for (const r of data[c]) for (const at of [r.updatedAt, r.createdAt]) if (typeof at === 'string' && at > last) last = at
  return last || null
}
