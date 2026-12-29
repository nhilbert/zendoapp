import type { DatabaseSync } from 'node:sqlite'
import { COLLECTIONS, TABLE, type Collection, getMeta, setMeta, transaction } from './db.ts'
import { STORE_VERSION } from '../src/domain/migrations.ts'
import { mergeImportedEvents, type MergeOptions } from '../src/domain/eventMerge.ts'
import { mergeRecord, recordLabel, sameValue } from '../src/domain/merge.ts'
import { checkRecord, checkSettings } from '../src/domain/schema.ts'
import { type Lists, joinNotes, joinReviews, readSnapshot, reconcile, reviewId } from '../src/domain/snapshot.ts'
import { withoutProject } from '../src/domain/visibility.ts'
import type { CalendarEvent, Project, Review, Settings } from '../src/domain/types.ts'

export interface Record_ {
  id: string
  [key: string]: unknown
}

export interface Snapshot {
  version: number
  inbox: Record_[]
  projects: Record_[]
  tasks: Record_[]
  events: Record_[]
  blocks: Record_[]
  reviews: Record_[]
  settings: Settings | null
}

/** What a browser's change started from: the record as it knew it (null = created there) and when it was edited. */
export interface Base {
  record: Record_ | null
  editedAt: string
}

export interface Changes {
  upserts?: Partial<Record<Collection, Record_[]>>
  deletes?: Partial<Record<Collection, string[]>>
  /** Only the settings that were changed (null: removed); the others stay as they are here. */
  settingsPatch?: Record<string, unknown>
  /** When each of them was changed there. One changed later on the server stays; without a time it counts as changed now. */
  settingsEditedAt?: Record<string, string>
  /** All settings at once, from browsers running an earlier version. */
  settings?: Settings
  /** Per collection and id. With a base, a write is merged with what changed on the server since (src/domain/merge.ts); without, it replaces. */
  bases?: Partial<Record<Collection, Record<string, Base>>>
}

/** Something a merge decided that the user may want to undo (shown by the browser that sent the change). */
export interface Replaced {
  collection: Collection
  id: string
  label: string
  /**
   * field: the later edit replaced these values. kept: a record deleted on one side stayed because the other side
   * changed it. detached: its project does not exist any more, so it now has none.
   */
  kind: 'field' | 'kept' | 'detached'
  /** whose value was replaced, or who deleted the record that was kept */
  from: 'browser' | 'server'
  fields?: string[]
  kept?: Record<string, unknown>
  replaced?: Record<string, unknown>
  /** when the replaced value (or the deletion) was made */
  replacedAt: string
}

/** A record that cannot be stored, with the fields that are wrong; everything else in the same request was. */
export interface Rejected {
  collection: Collection | 'settings'
  /** the record's id, or the name of the setting */
  id: string
  fields: string[]
}

export class BadRequest extends Error {}

function isRecordArray(x: unknown): x is Record_[] {
  return Array.isArray(x) && x.every((r) => r && typeof r === 'object' && typeof (r as Record_).id === 'string' && (r as Record_).id.length > 0)
}

export function validateChanges(body: unknown): Changes {
  if (!body || typeof body !== 'object') throw new BadRequest('body must be an object')
  const b = body as Changes
  for (const key of ['upserts', 'deletes'] as const) {
    const part = b[key]
    if (part === undefined) continue
    if (!part || typeof part !== 'object') throw new BadRequest(`${key} must be an object`)
    for (const [col, value] of Object.entries(part)) {
      if (!(COLLECTIONS as readonly string[]).includes(col)) throw new BadRequest(`unknown collection ${col}`)
      if (key === 'upserts' && !isRecordArray(value)) throw new BadRequest(`upserts.${col} must be records with ids`)
      if (key === 'deletes' && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) throw new BadRequest(`deletes.${col} must be ids`)
    }
  }
  for (const key of ['settings', 'settingsPatch'] as const) if (b[key] !== undefined && (!b[key] || typeof b[key] !== 'object' || Array.isArray(b[key]))) throw new BadRequest(`${key} must be an object`)
  if (b.bases !== undefined) {
    if (!b.bases || typeof b.bases !== 'object') throw new BadRequest('bases must be an object')
    for (const [col, byId] of Object.entries(b.bases)) {
      if (!(COLLECTIONS as readonly string[]).includes(col)) throw new BadRequest(`unknown collection ${col}`)
      if (!byId || typeof byId !== 'object') throw new BadRequest(`bases.${col} must be an object`)
      for (const base of Object.values(byId as Record<string, Base>)) {
        const ok =
          !!base &&
          typeof base === 'object' &&
          (base.record === null || isRecordArray([base.record])) &&
          typeof base.editedAt === 'string' &&
          !Number.isNaN(Date.parse(base.editedAt))
        if (!ok) throw new BadRequest(`bases.${col} must hold { record, editedAt }`)
      }
    }
  }
  if (b.settingsEditedAt !== undefined && !(b.settingsEditedAt && typeof b.settingsEditedAt === 'object' && Object.values(b.settingsEditedAt).every((at) => typeof at === 'string' && !Number.isNaN(Date.parse(at))))) throw new BadRequest('settingsEditedAt must hold times')
  return b
}

/**
 * Takes out what cannot be stored (src/domain/schema.ts), so that one bad record does not hold up everything else
 * a browser has to send. completed counts records that were filled in, i.e. are stored differently from what was sent.
 */
export function rejectInvalid(changes: Changes): { changes: Changes; rejected: Rejected[]; completed: number } {
  const rejected: Rejected[] = []
  let completed = 0
  const upserts: Changes['upserts'] = {}
  for (const col of COLLECTIONS) {
    const records = changes.upserts?.[col]
    if (!records) continue
    upserts[col] = records.flatMap((r) => {
      const checked = checkRecord(col, r)
      if (!checked.ok) {
        rejected.push({ collection: col, id: r.id, fields: checked.fields })
        return []
      }
      if (checked.completed) completed += 1
      return [checked.record]
    })
  }
  const out: Changes = { ...changes, upserts }
  for (const key of ['settings', 'settingsPatch'] as const) {
    if (!changes[key]) continue
    const checked = checkSettings(changes[key] as Record<string, unknown>)
    out[key] = checked.settings as unknown as Settings & Record<string, unknown>
    for (const name of checked.invalid) rejected.push({ collection: 'settings', id: name, fields: [name] })
  }
  return { changes: out, rejected, completed }
}

export function validateSnapshot(body: unknown): Snapshot {
  if (!body || typeof body !== 'object') throw new BadRequest('body must be an object')
  const b = body as Partial<Snapshot>
  for (const col of COLLECTIONS) {
    // This replaces everything: a missing list must not read as an empty one. Exports from before reviews existed lack them.
    const records = b[col] ?? (col === 'reviews' ? [] : undefined)
    if (!isRecordArray(records)) throw new BadRequest(`${col} must be records with ids`)
    if (new Set(records.map((r) => r.id)).size !== records.length) throw new BadRequest(`${col} holds the same id twice`)
  }
  if (b.version !== undefined && typeof b.version !== 'number') throw new BadRequest('version must be a number')
  if ((b.version ?? 1) > STORE_VERSION) throw new BadRequest(`version ${b.version} is newer than this Zendo (${STORE_VERSION})`)
  const { problem, unusable } = readSnapshot(b)
  if (problem) throw new BadRequest(unusable.length ? `cannot be stored: ${unusable.slice(0, 5).map((u) => `${u.collection} "${u.label}" (${u.fields.join(', ')})`).join('; ')}` : problem)
  return {
    version: b.version ?? 1,
    inbox: b.inbox ?? [],
    projects: b.projects ?? [],
    tasks: b.tasks ?? [],
    events: b.events ?? [],
    blocks: b.blocks ?? [],
    reviews: b.reviews ?? [],
    settings: (b.settings as Settings | undefined) ?? null,
  }
}

const asReplaced = (d: { collection: 'tasks' | 'events'; id: string; label: string; projectId: string }, deletedByBrowser: Set<string>, now: string): Replaced => ({
  collection: d.collection,
  id: d.id,
  label: d.label,
  kind: 'detached',
  from: deletedByBrowser.has(d.projectId) ? 'browser' : 'server',
  fields: ['projectId'],
  kept: { projectId: null },
  replaced: { projectId: d.projectId },
  replacedAt: now,
})

/**
 * Notes of a day or week are stored under a fixed id (reviewId). Browsers running an earlier version give new ones
 * a random id: they are filed under the fixed one, and count as begun there, so that they are joined with what is stored.
 */
function byDay(changes: Changes, now: string): { changes: Changes; renamed: number } {
  const key = (r: Record_ | null | undefined) => (r && typeof r.kind === 'string' && typeof r.date === 'string' ? reviewId(r.kind as Review['kind'], r.date) : undefined)
  const sent = changes.upserts?.reviews ?? []
  const other = sent.filter((r) => key(r) && key(r) !== r.id)
  const bases = { ...changes.bases?.reviews }
  const deletes = (changes.deletes?.reviews ?? []).map((id) => {
    const fixed = key(bases[id]?.record)
    if (!fixed || fixed === id) return id
    bases[fixed] = { ...bases[id], record: { ...bases[id].record!, id: fixed } }
    return fixed
  })
  const byKey = new Map<string, Record_[]>()
  for (const r of sent) byKey.set(key(r) ?? r.id, [...(byKey.get(key(r) ?? r.id) ?? []), r])
  const upserts = [...byKey].map(([id, rs]): Record_ => {
    if (rs.length === 1 && rs[0].id === id) return rs[0]
    const known = rs.length === 1 ? bases[rs[0].id] : undefined
    bases[id] = { record: known?.record ? { ...known.record, id } : null, editedAt: known?.editedAt ?? now }
    return joinReviews(rs) as Record_
  })
  if (!other.length && !changes.deletes?.reviews?.length) return { changes, renamed: 0 }
  return {
    changes: {
      ...changes,
      upserts: { ...changes.upserts, reviews: upserts },
      deletes: { ...changes.deletes, reviews: [...deletes, ...other.map((r) => r.id)] },
      bases: { ...changes.bases, reviews: bases },
    },
    renamed: other.length,
  }
}

/** How many answers are remembered: enough for a phone that lost one and stays away while other devices go on writing for days. */
const KEPT_ANSWERS = 2000

/** meta: when each setting was last changed (JSON, setting → time). */
const SETTINGS_EDITED = 'settings_edited'

/** Data access for the Zendo database. Rows store JSON; see db/migrations. */
export class Repo {
  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
  }

  isInitialized(): boolean {
    return getMeta(this.db, 'initialized') === '1'
  }

  /** Identifies this database for as long as it exists, also after a restore; a newly created one has another. */
  dbId(): string {
    return getMeta(this.db, 'db_id')!
  }

  /** ISO timestamp of the last write – lets clients skip refreshes when nothing changed. */
  changedAt(): string | null {
    return getMeta(this.db, 'changed_at') ?? null
  }

  /**
   * Marks a write (inside its transaction). The stamp always moves forward, even within the same
   * millisecond, so a client can tell from the previous one whether anybody else wrote in between.
   */
  private touch(now: string): string | null {
    const previous = getMeta(this.db, 'changed_at') ?? null
    const stamp = previous && now <= previous ? new Date(Date.parse(previous) + 1).toISOString() : now
    setMeta(this.db, 'initialized', '1')
    setMeta(this.db, 'changed_at', stamp)
    return previous
  }

  loadState(): Snapshot {
    const read = (col: Collection): Record_[] =>
      (this.db.prepare(`SELECT id, data FROM ${TABLE[col]}`).all() as { id: string; data: string }[]).flatMap((r) => {
        try {
          return [JSON.parse(r.data) as Record_]
        } catch {
          console.error(`${col} ${r.id} is not readable and was left out`)
          return []
        }
      })
    return {
      version: STORE_VERSION,
      inbox: read('inbox'),
      projects: read('projects'),
      tasks: read('tasks'),
      events: read('events'),
      blocks: read('blocks'),
      reviews: read('reviews'),
      settings: this.settings(),
    }
  }

  /**
   * previousChangedAt: the stamp this write replaced (see touch). A record with a base is merged with what
   * changed on the server since; adjusted counts the records now stored differently from what was sent
   * (the sender should pull), replaced lists what the merge decided against one side.
   */
  applyChanges(sent: Changes): { upserted: number; deleted: number; previousChangedAt: string | null; adjusted: number; replaced: Replaced[] } {
    const now = new Date().toISOString()
    let upserted = 0
    let deleted = 0
    const { changes, renamed } = byDay(sent, now)
    let adjusted = renamed
    const replaced: Replaced[] = []
    let previousChangedAt: string | null = null
    // An edit time from the future (a clock running ahead) counts as now.
    const notAfterNow = (time: string) => {
      const at = new Date(time).toISOString()
      return at < now ? at : now
    }
    const editTime = (b: Base) => notAfterNow(b.editedAt)
    transaction(this.db, () => {
      const privateGone = new Set<string>() // private projects deleted here: what is left of them stays private
      const nextTasks = new Set<string>() // tasks this browser sent as "next": their project keeps one next action
      for (const col of COLLECTIONS) {
        const bases = changes.bases?.[col] ?? {}
        const select = this.db.prepare(`SELECT data, updated_at FROM ${TABLE[col]} WHERE id = ?`)
        const current = (id: string) => {
          const row = select.get(id) as { data: string; updated_at: string } | undefined
          return row ? { record: JSON.parse(row.data) as Record_, at: row.updated_at } : null
        }
        const ups = changes.upserts?.[col] ?? []
        if (ups.length) {
          const stmt = this.db.prepare(
            `INSERT INTO ${TABLE[col]}(id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
          )
          for (const r of ups) {
            const base = bases[r.id]
            let record = r
            let at = now
            if (base) {
              at = editTime(base)
              const cur = current(r.id)
              if (!cur && base.record) {
                // Deleted on the server meanwhile. A calendar import removed the meeting: it stays gone.
                if (col === 'events' && r.source !== 'manual') {
                  adjusted += 1
                  continue
                }
                replaced.push({ collection: col, id: r.id, label: recordLabel(r), kind: 'kept', from: 'server', replacedAt: now })
              } else if (cur && base.record && !sameValue(cur.record, base.record)) {
                const merged = mergeRecord(col, base.record, r, cur.record, at >= cur.at)
                record = merged.record
                if (cur.at > at) at = cur.at
                if (!sameValue(record, r)) adjusted += 1
                for (const c of merged.conflicts) {
                  replaced.push({ collection: col, id: r.id, label: recordLabel(record), kind: 'field', ...c, replacedAt: c.from === 'server' ? cur.at : editTime(base) })
                }
              } else if (cur && !base.record && col === 'reviews' && !sameValue(cur.record, r)) {
                // Begun here and elsewhere: one note with both texts.
                record = { ...r, notes: joinNotes(String(cur.record.notes ?? ''), String(r.notes ?? '')) }
                if (cur.at > at) at = cur.at
                if (!sameValue(record, r)) adjusted += 1
              }
              if (col === 'tasks' && record.status === 'next' && typeof record.projectId === 'string') nextTasks.add(r.id)
            }
            stmt.run(r.id, JSON.stringify(record), at)
            upserted += 1
          }
        }
        const dels = changes.deletes?.[col] ?? []
        if (dels.length) {
          const stmt = this.db.prepare(`DELETE FROM ${TABLE[col]} WHERE id = ?`)
          for (const id of dels) {
            const base = bases[id]
            const cur = base?.record ? current(id) : null
            if (base?.record && cur && !sameValue(cur.record, base.record)) {
              // Changed on the server since this browser deleted it: it stays.
              adjusted += 1
              replaced.push({ collection: col, id, label: recordLabel(cur.record), kind: 'kept', from: 'browser', replacedAt: editTime(base) })
              continue
            }
            if (col === 'projects' && current(id)?.record.private) privateGone.add(id)
            deleted += Number(stmt.run(id).changes)
          }
        }
      }
      const loose = this.detachFromMissingProjects(new Set(changes.deletes?.projects), privateGone, now)
      adjusted += loose.detached.length + loose.removedBlocks
      for (const d of loose.detached) {
        // One line per record: this one also says that it was kept.
        const kept = replaced.findIndex((r) => r.kind === 'kept' && r.collection === d.collection && r.id === d.id)
        if (kept >= 0) replaced.splice(kept, 1)
        replaced.push(d)
      }
      for (const r of this.singleNext(nextTasks, now)) {
        adjusted += 1
        replaced.push(r)
      }
      if (changes.settings) this.saveSettings(changes.settings, now)
      if (changes.settingsPatch) {
        const next = { ...(this.settings() as Record<string, unknown> | null) }
        const edited = this.settingsEdited()
        for (const [k, v] of Object.entries(changes.settingsPatch)) {
          const at = changes.settingsEditedAt?.[k] ? notAfterNow(changes.settingsEditedAt[k]) : now
          if (at < (edited[k] ?? '')) {
            adjusted += 1
            continue
          }
          if (v === null) delete next[k]
          else next[k] = v
          edited[k] = at
        }
        this.saveSettings(next as unknown as Settings, now)
        setMeta(this.db, SETTINGS_EDITED, JSON.stringify(edited))
      }
      previousChangedAt = this.touch(now)
    })
    return { upserted, deleted, previousChangedAt, adjusted, replaced }
  }

  /**
   * A project deleted on one side may still get tasks, meetings or blocks from the other. No page would show them:
   * tasks and meetings go on without a project (reported), blocks go. They stay private if the project was and is
   * deleted by this very write; nothing is kept about projects deleted earlier.
   */
  private detachFromMissingProjects(deletedNow: Set<string>, privateGone: Set<string>, now: string): { detached: Replaced[]; removedBlocks: number } {
    const missing = `json_extract(data, '$.projectId') IS NOT NULL AND json_extract(data, '$.projectId') NOT IN (SELECT id FROM projects)`
    const detached: Replaced[] = []
    for (const collection of ['tasks', 'events'] as const) {
      const rows = this.db.prepare(`SELECT data FROM ${TABLE[collection]} WHERE ${missing}`).all() as { data: string }[]
      const write = this.db.prepare(`UPDATE ${TABLE[collection]} SET data = ? WHERE id = ?`)
      for (const row of rows) {
        const r = JSON.parse(row.data) as Record_
        write.run(JSON.stringify(withoutProject(r, privateGone.has(String(r.projectId)))), r.id)
        detached.push(asReplaced({ collection, id: r.id, label: recordLabel(r), projectId: String(r.projectId) }, deletedNow, now))
      }
    }
    return { detached, removedBlocks: Number(this.db.prepare(`DELETE FROM plan_blocks WHERE ${missing}`).run().changes) }
  }

  /**
   * Two devices can each pick a different next action for the same project; merged, the project would
   * have two. The one edited last stays next, the others become to-dos (reported, so they can be restored).
   */
  private singleNext(sent: Set<string>, now: string): Replaced[] {
    if (!sent.size) return []
    const out: Replaced[] = []
    const byProject = this.db.prepare(`SELECT data, updated_at FROM tasks WHERE json_extract(data, '$.projectId') = ? AND json_extract(data, '$.status') = 'next'`)
    const write = this.db.prepare(`UPDATE tasks SET data = ?, updated_at = ? WHERE id = ?`)
    const projects = new Set(
      [...sent].map((id) => (this.db.prepare(`SELECT json_extract(data, '$.projectId') AS p FROM tasks WHERE id = ?`).get(id) as { p: string | null } | undefined)?.p),
    )
    for (const projectId of projects) {
      if (!projectId) continue
      const next = (byProject.all(projectId) as { data: string; updated_at: string }[]).map((row) => ({ task: JSON.parse(row.data) as Record_, at: row.updated_at }))
      if (next.length < 2) continue
      const edited = (x: (typeof next)[number]) => String(x.task.updatedAt ?? x.at)
      next.sort((a, b) => (edited(b) > edited(a) ? 1 : edited(b) < edited(a) ? -1 : 0))
      for (const { task, at } of next.slice(1)) {
        write.run(JSON.stringify({ ...task, status: 'todo', updatedAt: now }), now, task.id)
        out.push({
          collection: 'tasks',
          id: task.id,
          label: recordLabel(task),
          kind: 'field',
          from: sent.has(task.id) ? 'browser' : 'server',
          fields: ['status'],
          kept: { status: 'todo' },
          replaced: { status: 'next' },
          replacedAt: at,
        })
      }
    }
    return out
  }

  /**
   * Replaces everything with the snapshot, brought to the current shape and with links between records put right
   * first; adjusted and replaced as in applyChanges.
   */
  replaceAll(raw: Snapshot): { adjusted: number; replaced: Replaced[] } {
    const { snapshot, problem } = readSnapshot(raw)
    if (!snapshot || problem) throw new BadRequest(problem ?? 'not_a_snapshot')
    const { data: snap, detached, removedBlocks, joinedReviews } = reconcile(snapshot as Lists, this.loadState().projects)
    const now = new Date().toISOString()
    transaction(this.db, () => {
      for (const col of COLLECTIONS) {
        this.db.exec(`DELETE FROM ${TABLE[col]}`)
        const stmt = this.db.prepare(`INSERT INTO ${TABLE[col]}(id, data, updated_at) VALUES (?, ?, ?)`)
        for (const r of snap[col]) stmt.run(r.id, JSON.stringify(r), now)
      }
      if (snapshot.settings) this.saveSettings(snapshot.settings as Settings, now)
      this.touch(now)
    })
    return { adjusted: detached.length + removedBlocks + joinedReviews, replaced: detached.map((d) => asReplaced(d, new Set(), now)) }
  }

  /**
   * Replace all events of one source (m365 or ics) with a fresh import, merged by mergeImportedEvents:
   * known events keep their id and the user's overrides (kind, project, private flag), new occurrences of
   * linked series get their project, and with a window linked history is kept. Manual events are untouched.
   */
  replaceEvents(
    source: 'm365' | 'ics',
    incoming: Omit<CalendarEvent, 'id'>[],
    window: Pick<MergeOptions, 'windowFrom' | 'keepLinkedSince'> = {},
  ): { total: number; kept: number; removed: number } {
    const now = new Date().toISOString()
    let result: { total: number; kept: number; removed: number } = { total: 0, kept: 0, removed: 0 }
    transaction(this.db, () => {
      const parse = (rows: unknown[]) => (rows as { data: string }[]).map((r) => JSON.parse(r.data))
      const previous: CalendarEvent[] = parse(this.db.prepare(`SELECT data FROM events WHERE source = ?`).all(source))
      const projects: Project[] = parse(this.db.prepare(`SELECT data FROM projects`).all())
      const { events, ...counts } = mergeImportedEvents(previous, incoming.map((ev) => ({ ...ev, source })), { ...window, projects })
      result = counts
      const upsert = this.db.prepare(`INSERT INTO events(id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
      for (const ev of events) upsert.run(ev.id, JSON.stringify(ev), now)
      const keep = new Set(events.map((e) => e.id))
      const del = this.db.prepare(`DELETE FROM events WHERE id = ?`)
      for (const e of previous) if (!keep.has(e.id)) del.run(e.id)
      this.touch(now)
    })
    return result
  }

  /** What was answered to the request with this id; undefined: it never arrived, or too long ago. */
  answerTo(requestId: string): object | undefined {
    const row = this.db.prepare(`SELECT answer FROM sent_requests WHERE id = ?`).get(requestId) as { answer: string } | undefined
    return row && (JSON.parse(row.answer) as object)
  }

  /**
   * Carries out a write once per request id, however often it arrives: a browser that got no answer cannot know whether
   * the write was made, and sends it again. The answer is kept in the same transaction and repeated then.
   */
  once<T extends object>(requestId: string | undefined, write: () => T): T | (T & { repeated: true }) {
    if (!requestId) return write()
    return transaction(this.db, () => {
      const before = this.answerTo(requestId)
      if (before) return { ...(before as T), repeated: true as const }
      const answer = write()
      this.db.prepare(`INSERT INTO sent_requests(id, answer) VALUES (?, ?)`).run(requestId, JSON.stringify(answer))
      this.db.prepare(`DELETE FROM sent_requests WHERE n <= (SELECT max(n) FROM sent_requests) - ?`).run(KEPT_ANSWERS)
      return answer
    })
  }

  getMeta(key: string): string | undefined {
    return getMeta(this.db, key)
  }

  setMeta(key: string, value: string): void {
    setMeta(this.db, key, value)
  }

  /** Quick capture from outside the app (CLI, bookmarklet). */
  addInboxItem(text: string): Record_ {
    const item = { id: crypto.randomUUID(), text: text.trim(), createdAt: new Date().toISOString() }
    this.applyChanges({ upserts: { inbox: [item] } })
    return item
  }

  private settings(): Settings | null {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = 'settings'`).get() as { value: string } | undefined
    return row ? (JSON.parse(row.value) as Settings) : null
  }

  /** When each setting was last changed. */
  private settingsEdited(): Record<string, string> {
    return JSON.parse(getMeta(this.db, SETTINGS_EDITED) ?? '{}') as Record<string, string>
  }

  /** Replaces all settings; those that differ count as changed now. */
  private saveSettings(settings: Settings, now: string): void {
    const [before, after] = [this.settings() ?? {}, settings] as unknown as Record<string, unknown>[]
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !sameValue(before[k], after[k]))
    if (changed.length) setMeta(this.db, SETTINGS_EDITED, JSON.stringify({ ...this.settingsEdited(), ...Object.fromEntries(changed.map((k) => [k, now])) }))
    this.db
      .prepare(`INSERT INTO settings(key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(JSON.stringify(settings))
  }
}
