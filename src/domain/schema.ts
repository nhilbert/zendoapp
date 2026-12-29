import * as z from 'zod/mini'
import { DEFAULT_SETTINGS } from './types.ts'
import { canonical, type Rec } from './merge.ts'

/**
 * What a record must look like to be stored: checked by the server when changes arrive, by the import before
 * anything is replaced, and once over the existing data when the server starts.
 *  - Strict on what the rest of the app relies on: ids, enums, dates, times.
 *  - Lenient on what may be missing: optional fields left empty (null, '') are dropped, missing lists and
 *    bookkeeping are filled in.
 *  - Fields it does not know pass through, so a newer version's additions survive.
 * Pure: no clock, no storage.
 */

// The app's pages allow no eval (server/app.ts, CSP); without this zod would try it to compile faster parsers.
z.config({ jitless: true })

export const COLLECTIONS = ['inbox', 'projects', 'tasks', 'events', 'blocks', 'reviews'] as const
export type Collection = (typeof COLLECTIONS)[number]

/** For records without a time stamp: older than anything. */
const LONG_AGO = '1970-01-01T00:00:00.000Z'

/** A day that exists. Any year with four digits: a date field sends 0002-10-05 while "2026" is being typed. */
function isDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const [y, month, day] = m.slice(1).map(Number)
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  return month >= 1 && month <= 12 && day >= 1 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
}

const id = z.string().check(z.minLength(1))
const day = z.string().check(z.refine(isDay))
const time = z.string().check(z.regex(/^([01]\d|2[0-3]):[0-5]\d$/))
const stamp = z.string().check(z.refine((s) => !Number.isNaN(Date.parse(s))))
const dayOrNone = z.optional(z.string().check(z.refine((s) => s === '' || isDay(s))))
const text = z.optional(z.string())
const flag = z.optional(z.boolean())
const withId = z.looseObject({ id })
const recurrence = z.enum(['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'])
const taskStatus = z.enum(['next', 'todo', 'waiting', 'someday', 'done'])

const RECORDS = {
  inbox: z.looseObject({ id, text: z.string(), createdAt: z._default(stamp, LONG_AGO) }),
  projects: z.looseObject({
    id,
    name: z.string(),
    goals: z.optional(z.array(z.looseObject({ id, text: z.string() }))),
    notes: text,
    status: z._default(z.enum(['active', 'planned', 'someday', 'archived']), 'active'),
    color: z._default(z.enum(['sage', 'clay', 'slate', 'plum', 'ochre', 'moss', 'dusk', 'sand']), 'sage'),
    dueDate: z.optional(day),
    private: flag,
    meetingSeries: z.optional(z.array(z.string())),
    order: z.optional(z.number()),
    createdAt: z._default(stamp, LONG_AGO),
    updatedAt: z._default(stamp, LONG_AGO),
  }),
  tasks: z.looseObject({
    id,
    title: z.string(),
    description: text,
    projectId: z._default(z.nullable(id), null),
    status: z._default(taskStatus, 'todo'),
    priority: z._default(z.enum(['high', 'normal', 'low']), 'normal'),
    estimateMinutes: z.optional(z.number()),
    dueDate: z.optional(day),
    plannedDate: z.optional(day),
    plannedStart: z.optional(time),
    waitingFor: text,
    recurrence: z.optional(recurrence),
    recurrenceAnchor: z.optional(day),
    regularDates: z.optional(z.looseObject({ dueDate: dayOrNone, plannedDate: dayOrNone, plannedStart: text })),
    spawnedFrom: text,
    statusBeforeDone: z.optional(taskStatus),
    private: flag,
    notes: z._default(z.array(z.looseObject({ id, text: z.string() })), []),
    order: z._default(z.number(), 0),
    createdAt: z._default(stamp, LONG_AGO),
    updatedAt: z._default(stamp, LONG_AGO),
    completedAt: z.optional(stamp),
  }),
  events: z.looseObject({
    id,
    title: z.string(),
    date: day,
    start: time,
    end: time,
    allDay: flag,
    kind: z._default(z.enum(['online', 'workshop', 'in_person', 'coaching', 'other']), 'other'),
    availability: z.optional(z.enum(['busy', 'free', 'tentative', 'oof'])),
    ownAvailability: flag,
    private: flag,
    location: text,
    joinUrl: text,
    projectId: z.optional(z.nullable(id)),
    notes: text,
    source: z._default(z.enum(['manual', 'ics', 'm365']), 'manual'),
    externalId: text,
    seriesId: text,
  }),
  blocks: z.looseObject({ id, date: day, projectId: z._default(z.nullable(id), null), size: z.literal([0.25, 0.5, 0.75, 1]), note: text }),
  reviews: z.looseObject({ id, kind: z.enum(['daily', 'weekly']), date: day, notes: z._default(z.string(), ''), updatedAt: z._default(stamp, LONG_AGO) }),
}

/** Fields where an empty string means "nothing chosen". Texts keep it: it is what the user left there. */
const EMPTY_MEANS_NONE = new Set(['dueDate', 'plannedDate', 'plannedStart', 'recurrence', 'recurrenceAnchor', 'statusBeforeDone', 'completedAt', 'availability', 'projectId', 'createdAt', 'updatedAt'])
/** What a start-up repair puts in place of a required value that is missing or unusable. */
const LAST_RESORT: Rec = { id: '', text: '', name: '', title: '', date: '1970-01-01', start: '00:00', end: '23:59', size: 0.5, kind: 'daily' }

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const withoutEmpty = (raw: Record<string, unknown>) => Object.fromEntries(Object.entries(raw).filter(([k, v]) => v !== null && v !== undefined && !(v === '' && EMPTY_MEANS_NONE.has(k))))

export type Checked = { ok: true; record: Rec; /** something was missing or empty and has been filled in or dropped */ completed: boolean } | { ok: false; /** the fields that cannot be stored */ fields: string[] }

export function checkRecord(collection: Collection, raw: unknown): Checked {
  if (!isObject(raw)) return { ok: false, fields: ['id'] }
  const parsed = z.safeParse(RECORDS[collection], withoutEmpty(raw))
  if (!parsed.success) return { ok: false, fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))] }
  const record = JSON.parse(JSON.stringify(parsed.data)) as Rec
  // An explicit "no project" of an event says the same as none: not worth rewriting.
  if (raw.projectId === null && !('projectId' in record)) record.projectId = null
  return { ok: true, record, completed: canonical(record) !== canonical(raw) }
}

/** The same record with every unusable value dropped or replaced, so that reading it cannot fail. Null: it has no id. */
export function repairRecord(collection: Collection, raw: unknown): { record: Rec; fields: string[] } | null {
  if (!isObject(raw) || !z.safeParse(withId, raw).success) return null
  let current: Record<string, unknown> = raw
  const fields = new Set<string>()
  // First without the unusable values (optional ones and those with a default are fine then), then with stand-ins.
  for (const standIn of [false, true]) {
    const r = checkRecord(collection, current)
    if (r.ok) return { record: r.record, fields: [...fields] }
    r.fields.forEach((f) => fields.add(f))
    current = { ...current, ...Object.fromEntries(r.fields.map((f) => [f, standIn ? LAST_RESORT[f] : undefined])) }
  }
  const r = checkRecord(collection, current)
  return r.ok ? { record: r.record, fields: [...fields] } : null
}

const SETTINGS = z.looseObject({
  locale: z.optional(z.enum(['en', 'de'])),
  workdayStart: z.optional(time),
  workdayEnd: z.optional(time),
  workDays: z.optional(z.array(z.literal([1, 2, 3, 4, 5, 6, 7]))),
  budgetStart: z.optional(time),
  budgetEnd: z.optional(time),
  dayCapacityHours: z.optional(z.number().check(z.gt(0))),
  hidePrivate: flag,
  autoClarify: flag,
  calendar: z.optional(z.looseObject({ account: z.optional(z.nullable(z.string())), lastSync: text })),
})

/** Settings key by key: the usable ones, and the names of the others. */
export function checkSettings(raw: Record<string, unknown>): { settings: Record<string, unknown>; invalid: string[] } {
  const parsed = z.safeParse(SETTINGS, withoutEmpty(raw))
  const invalid = parsed.success ? [] : [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))]
  // null for a known setting means "remove it" (see Changes.settingsPatch); one without which the app cannot run stays.
  const settings = Object.fromEntries(Object.entries(raw).filter(([k, v]) => v !== undefined && !invalid.includes(k) && !(v === null && k in DEFAULT_SETTINGS)))
  return { settings, invalid }
}
