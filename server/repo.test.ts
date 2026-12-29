import { describe, expect, it } from 'vitest'
import { openDb } from './db.ts'
import { BadRequest, Repo, rejectInvalid, validateChanges, validateSnapshot } from './repo.ts'

const fresh = () => new Repo(openDb(':memory:'))

describe('Repo', () => {
  it('starts empty and uninitialized', () => {
    const repo = fresh()
    expect(repo.isInitialized()).toBe(false)
    expect(repo.loadState().tasks).toEqual([])
    expect(repo.loadState().settings).toBeNull()
  })
  it('applies upserts, updates and deletes in one transaction', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { tasks: [{ id: 't1', title: 'a', status: 'todo' }, { id: 't2', title: 'b', status: 'next' }] } })
    expect(repo.isInitialized()).toBe(true)
    repo.applyChanges({ upserts: { tasks: [{ id: 't1', title: 'a2', status: 'waiting' }] }, deletes: { tasks: ['t2'] }, settings: { locale: 'de' } as never })
    const s = repo.loadState()
    expect(s.tasks).toEqual([{ id: 't1', title: 'a2', status: 'waiting' }])
    expect(s.settings).toEqual({ locale: 'de' })
    expect(repo.changedAt()).toBeTruthy()
  })
  it('reports the stamp each write replaced, always moving forward', () => {
    const repo = fresh()
    const first = repo.applyChanges({ upserts: { inbox: [{ id: 'a', text: 'a' }] } })
    expect(first.previousChangedAt).toBeNull()
    const stamp1 = repo.changedAt()!
    const second = repo.applyChanges({ upserts: { inbox: [{ id: 'b', text: 'b' }] } })
    expect(second.previousChangedAt).toBe(stamp1)
    expect(repo.changedAt()! > stamp1).toBe(true) // also within the same millisecond
  })
  describe('merging changes sent with a base', () => {
    const task = { id: 't1', title: 'Send offer', status: 'next', projectId: 'p1', plannedDate: '2026-10-29', notes: [], updatedAt: '2026-10-27T08:00:00.000Z' }
    const seeded = () => {
      const repo = fresh()
      repo.applyChanges({ upserts: { projects: [{ id: 'p1', name: 'P' }], tasks: [task] } })
      return repo
    }
    const at = (iso: string) => ({ record: task, editedAt: iso })
    const stored = (repo: Repo, id = 't1') => repo.loadState().tasks.find((t) => t.id === id)

    it('writes as sent when nobody changed the record since', () => {
      const repo = seeded()
      const r = repo.applyChanges({ upserts: { tasks: [{ ...task, title: 'new' }] }, bases: { tasks: { t1: at('2026-10-27T09:00:00.000Z') } } })
      expect(stored(repo)!.title).toBe('new')
      expect(r).toMatchObject({ adjusted: 0, replaced: [] })
    })
    it('merges an offline edit with a change made elsewhere instead of overwriting it', () => {
      const repo = seeded()
      repo.applyChanges({ upserts: { tasks: [{ ...task, status: 'done', completedAt: '2026-10-27T10:40:00.000Z' }] } }) // the phone, without base
      const r = repo.applyChanges({ upserts: { tasks: [{ ...task, title: 'Send offer to Jana' }] }, bases: { tasks: { t1: at('2026-10-27T09:12:00.000Z') } } })
      expect(stored(repo)).toMatchObject({ title: 'Send offer to Jana', status: 'done', completedAt: '2026-10-27T10:40:00.000Z' })
      expect(r.adjusted).toBe(1)
      expect(r.replaced).toEqual([])
    })
    it('lets the later edit win a field changed on both sides and reports the replaced value', () => {
      const repo = seeded()
      repo.applyChanges({ upserts: { tasks: [{ ...task, plannedDate: '2026-11-02' }] } }) // written now, i.e. after the offline edit
      const r = repo.applyChanges({ upserts: { tasks: [{ ...task, plannedDate: '2026-10-30' }] }, bases: { tasks: { t1: at('2026-10-27T09:12:00.000Z') } } })
      expect(stored(repo)!.plannedDate).toBe('2026-11-02')
      expect(r.replaced).toEqual([
        expect.objectContaining({ collection: 'tasks', id: 't1', label: 'Send offer', kind: 'field', from: 'browser', replaced: { plannedDate: '2026-10-30' }, replacedAt: '2026-10-27T09:12:00.000Z' }),
      ])
    })
    it('keeps a record deleted here but changed elsewhere, and one deleted elsewhere but changed here', () => {
      const repo = seeded()
      repo.applyChanges({ upserts: { tasks: [{ ...task, title: 'changed on the phone' }] } })
      const del = repo.applyChanges({ deletes: { tasks: ['t1'] }, bases: { tasks: { t1: at('2026-10-27T09:00:00.000Z') } } })
      expect(stored(repo)!.title).toBe('changed on the phone')
      expect(del.replaced).toEqual([expect.objectContaining({ kind: 'kept', from: 'browser' })])

      const repo2 = seeded()
      repo2.applyChanges({ deletes: { tasks: ['t1'] } })
      const up = repo2.applyChanges({ upserts: { tasks: [{ ...task, title: 'edited offline' }] }, bases: { tasks: { t1: at('2026-10-27T09:00:00.000Z') } } })
      expect(stored(repo2)!.title).toBe('edited offline')
      expect(up.replaced).toEqual([expect.objectContaining({ kind: 'kept', from: 'server' })])
    })
    it('deletes as asked when the record is unchanged, and leaves a meeting the calendar import removed gone', () => {
      const repo = seeded()
      repo.applyChanges({ deletes: { tasks: ['t1'] }, bases: { tasks: { t1: at('2026-10-27T09:00:00.000Z') } } })
      expect(stored(repo)).toBeUndefined()
      const meeting = { id: 'e1', title: 'Jour fixe', date: '2026-10-28', source: 'm365' }
      repo.applyChanges({ upserts: { events: [meeting] } })
      repo.applyChanges({ deletes: { events: ['e1'] } }) // the calendar sync
      const r = repo.applyChanges({ upserts: { events: [{ ...meeting, projectId: 'p1' }] }, bases: { events: { e1: { record: meeting, editedAt: '2026-10-27T09:00:00.000Z' } } } })
      expect(repo.loadState().events).toEqual([])
      expect(r.adjusted).toBe(1)
    })
    it('keeps one next action per project when two devices each picked one', () => {
      const repo = seeded()
      repo.applyChanges({ upserts: { tasks: [{ ...task, id: 't2', title: 'Book room', status: 'next', updatedAt: '2026-10-27T10:40:00.000Z' }, { ...task, status: 'todo' }] } })
      const base2 = { ...task, id: 't3', status: 'todo' }
      repo.applyChanges({ upserts: { tasks: [base2] } })
      const r = repo.applyChanges({
        upserts: { tasks: [{ ...base2, status: 'next', updatedAt: '2026-10-27T09:12:00.000Z' }] },
        bases: { tasks: { t3: { record: base2, editedAt: '2026-10-27T09:12:00.000Z' } } },
      })
      const next = repo.loadState().tasks.filter((t) => t.status === 'next').map((t) => t.id)
      expect(next).toEqual(['t2'])
      expect(r.replaced).toEqual([expect.objectContaining({ id: 't3', from: 'browser', kept: { status: 'todo' }, replaced: { status: 'next' } })])
    })
    it('treats an edit time from the future as now', () => {
      const repo = seeded()
      repo.applyChanges({ upserts: { tasks: [{ ...task, plannedDate: '2026-11-02' }] } })
      const r = repo.applyChanges({ upserts: { tasks: [{ ...task, plannedDate: '2026-10-30' }] }, bases: { tasks: { t1: at('2999-01-01T00:00:00.000Z') } } })
      expect(stored(repo)!.plannedDate).toBe('2026-10-30')
      expect(r.replaced[0].from).toBe('server')
    })
    it('rejects malformed bases', () => {
      expect(() => validateChanges({ bases: { tasks: { t1: { record: task } } } })).toThrow(BadRequest)
      expect(() => validateChanges({ bases: { nope: {} } })).toThrow(BadRequest)
      expect(() => validateChanges({ bases: { tasks: { t1: { record: null, editedAt: '2026-10-27T09:00:00.000Z' } } } })).not.toThrow()
    })
  })
  it('replaceAll migrates old snapshots', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { inbox: [{ id: 'old', text: 'gone' }] } })
    repo.replaceAll({
      version: 1,
      inbox: [],
      projects: [{ id: 'p', name: 'P', status: 'on_hold', outcome: 'Goal' }],
      tasks: [],
      events: [],
      blocks: [],
      reviews: [],
      settings: { locale: 'en', workdayStart: '08:00', workdayEnd: '18:00', workDays: [1], dayCapacityHours: 8 } as never,
    })
    const s = repo.loadState()
    expect(s.inbox).toEqual([])
    expect(s.projects[0]).toMatchObject({ status: 'planned', goals: [{ text: 'Goal' }] })
    expect((s.settings as { budgetStart?: string })?.budgetStart).toBe('07:00')
  })
  it('validates change and snapshot payloads', () => {
    expect(() => validateChanges({ upserts: { nope: [] } })).toThrow(BadRequest)
    expect(() => validateChanges({ upserts: { tasks: [{ title: 'no id' }] } })).toThrow(BadRequest)
    expect(() => validateChanges({ deletes: { tasks: [1] } })).toThrow(BadRequest)
    expect(validateChanges({ upserts: { tasks: [{ id: 'x' }] } }).upserts?.tasks).toHaveLength(1)
    expect(() => validateSnapshot({ tasks: 'nope' })).toThrow(BadRequest)
    expect(() => validateSnapshot({})).toThrow(BadRequest) // would empty the database
    expect(validateSnapshot({ inbox: [], projects: [], tasks: [], events: [], blocks: [] }).version).toBe(1)
  })
  it('captures inbox items from outside', () => {
    const repo = fresh()
    const item = repo.addInboxItem('  Idea  ')
    expect(item.text).toBe('Idea')
    expect(repo.loadState().inbox).toHaveLength(1)
  })
})

describe('records the app could not read', () => {
  const at = '2026-10-20T08:00:00.000Z'
  const good = { id: 'a', title: 'fine', projectId: null, status: 'todo', priority: 'normal', notes: [], order: 1, createdAt: at, updatedAt: at }
  it('are taken out one by one and named; the rest goes on, unknown fields included', () => {
    const r = rejectInvalid({
      upserts: { tasks: [{ ...good, later: 1 }, { ...good, id: 'b', status: 'later' }], reviews: [{ id: 'r', kind: 'daily', date: 'today' }] },
      settingsPatch: { workdayStart: 'early', hidePrivate: true },
    })
    expect(r.changes.upserts).toEqual({ tasks: [{ ...good, later: 1 }], reviews: [] })
    expect(r.changes.settingsPatch).toEqual({ hidePrivate: true })
    expect(r.completed).toBe(0)
    expect(r.rejected).toEqual([
      { collection: 'tasks', id: 'b', fields: ['status'] },
      { collection: 'reviews', id: 'r', fields: ['date'] },
      { collection: 'settings', id: 'workdayStart', fields: ['workdayStart'] },
    ])
  })
  it('an import with one is refused as a whole and says which', () => {
    const snap = { inbox: [], projects: [], tasks: [{ ...good, dueDate: 'soon' }], events: [], blocks: [] }
    expect(() => validateSnapshot(snap)).toThrow(/tasks "fine" \(dueDate\)/)
    expect(() => validateSnapshot({ ...snap, tasks: [good, good] })).toThrow(BadRequest)
    expect(() => validateSnapshot({ ...snap, tasks: [], version: 99 })).toThrow(/newer/)
  })
})

describe('links to projects that are gone', () => {
  const task = (id: string, projectId: string | null, status = 'next') => ({ id, title: id, projectId, status, updatedAt: '2026-10-27T08:00:00.000Z' })
  it('applyChanges frees tasks and meetings, removes blocks, and reports who deleted the project', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { projects: [{ id: 'p', name: 'P' }], tasks: [task('mine', 'p')] } })
    // an agent adds something the browser does not know, then the browser deletes the project with what it knows
    repo.applyChanges({ upserts: { tasks: [task('agent', 'p', 'todo')], events: [{ id: 'e', title: 'Meeting', projectId: 'p' }], blocks: [{ id: 'b', date: '2026-10-28', projectId: 'p', size: 0.5 }] } })
    const r = repo.applyChanges({ deletes: { projects: ['p'], tasks: ['mine'] } })
    const s = repo.loadState()
    expect(s.tasks).toEqual([task('agent', null, 'todo')])
    expect(s.events[0].projectId).toBeNull()
    expect(s.blocks).toEqual([])
    expect(r.adjusted).toBe(3)
    expect(r.replaced.map((x) => [x.kind, x.collection, x.id, x.from])).toEqual([['detached', 'tasks', 'agent', 'browser'], ['detached', 'events', 'e', 'browser']])
  })
  it.each([true, false])('what is left of a deleted project keeps its privacy (private: %s)', (isPrivate) => {
    const repo = fresh()
    const later = { tasks: [task('t', 'p', 'todo')], events: [{ id: 'e', title: 'Meeting', date: '2026-10-28', start: '09:00', end: '10:00', kind: 'online', source: 'manual', projectId: 'p' }] }
    repo.applyChanges({ upserts: { projects: [{ id: 'p', name: 'P', private: isPrivate }], ...later } })
    repo.applyChanges({ deletes: { projects: ['p'] } })
    const flags = () => [...repo.loadState().tasks, ...repo.loadState().events].map((r) => [r.projectId, !!r.private])
    expect(flags()).toEqual([[null, isPrivate], [null, isPrivate]])
    // the same when an import leaves the project out
    repo.applyChanges({ upserts: { projects: [{ id: 'p', name: 'P', private: isPrivate }], ...later } })
    repo.replaceAll({ version: 4, inbox: [], projects: [], blocks: [], reviews: [], settings: null, ...later } as never)
    expect(flags()).toEqual([[null, isPrivate], [null, isPrivate]])
  })
  it('replaceAll does the same', () => {
    const repo = fresh()
    const r = repo.replaceAll({ version: 4, inbox: [], projects: [], tasks: [task('t', 'nowhere')], events: [], blocks: [{ id: 'b', date: '2026-10-28', projectId: 'nowhere', size: 0.5 }], reviews: [], settings: null })
    expect(repo.loadState().tasks[0]).toMatchObject({ projectId: null, status: 'next' })
    expect(repo.loadState().blocks).toEqual([])
    expect(r).toMatchObject({ adjusted: 2, replaced: [expect.objectContaining({ kind: 'detached', id: 't' })] })
  })
})

describe('settings', () => {
  it('a patch changes only its keys, null removes one; whole settings from earlier versions still replace', () => {
    const repo = fresh()
    repo.applyChanges({ settings: { locale: 'de', workdayStart: '08:00', autoClarify: true } as never })
    repo.applyChanges({ settingsPatch: { hidePrivate: true, autoClarify: null } })
    expect(repo.loadState().settings).toEqual({ locale: 'de', workdayStart: '08:00', hidePrivate: true })
    repo.applyChanges({ settings: { locale: 'en' } as never })
    expect(repo.loadState().settings).toEqual({ locale: 'en' })
  })
})

describe('notes of a day', () => {
  const base = (record: Record<string, unknown> | null) => ({ record: record as never, editedAt: '2026-10-20T09:00:00.000Z' })
  const note = (id: string, notes: string) => ({ id, kind: 'daily', date: '2026-10-20', notes, updatedAt: '2026-10-20T09:00:00.000Z' })
  const FIXED = 'daily:2026-10-20'
  const notes = (repo: Repo) => repo.loadState().reviews.map((r) => [r.id, r.notes])

  it('begun on both sides are joined; sending the same again repeats nothing', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { reviews: [note(FIXED, 'desk')] } })
    const change = { upserts: { reviews: [note(FIXED, 'train')] }, bases: { reviews: { [FIXED]: base(null) } } }
    expect(repo.applyChanges(change).adjusted).toBe(1)
    repo.applyChanges(change) // the answer got lost, the browser sends again
    expect(notes(repo)).toEqual([[FIXED, 'desk\n\ntrain']])
  })
  it('of browsers that still use random ids are filed under the fixed one, with or without a base', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { reviews: [note('u1', 'one')] }, bases: { reviews: { u1: base(null) } } })
    expect(notes(repo)).toEqual([[FIXED, 'one']])
    repo.applyChanges({ upserts: { reviews: [note('u2', 'two')] } })
    expect(notes(repo)).toEqual([[FIXED, 'one\n\ntwo']])
    // it goes on editing the record it knows under the random id
    const known = note('u1', 'one\n\ntwo')
    const r = repo.applyChanges({ upserts: { reviews: [{ ...known, notes: 'rewritten' }] }, bases: { reviews: { u1: base(known) } } })
    expect(notes(repo)).toEqual([[FIXED, 'rewritten']])
    expect(r).toMatchObject({ adjusted: 1, replaced: [] })
  })
})

describe('replaceEvents', () => {
  it('replaces a source, keeps overrides by external id, leaves manual events alone', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { events: [{ id: 'manual', title: 'Coaching', date: '2026-10-20', start: '09:00', end: '10:00', kind: 'coaching', source: 'manual' }] } })
    const base = { date: '2026-10-21', start: '10:00', end: '11:00', kind: 'online' as const, source: 'm365' as const }
    repo.replaceEvents('m365', [{ ...base, title: 'A', externalId: 'a#2026-10-21' }, { ...base, title: 'B', externalId: 'b#2026-10-21' }])
    const b = repo.loadState().events.find((e) => e.title === 'B') as unknown as { id: string }
    repo.applyChanges({ upserts: { events: [{ ...b, title: 'B', kind: 'workshop', private: true, date: '2026-10-21', start: '10:00', end: '11:00', source: 'm365', externalId: 'b#2026-10-21' }] } })
    const r = repo.replaceEvents('m365', [{ ...base, title: 'B moved', start: '14:00', end: '15:00', externalId: 'b#2026-10-21' }, { ...base, title: 'C', externalId: 'c#2026-10-22' }])
    expect(r).toEqual({ total: 2, kept: 1, removed: 1 })
    const events = repo.loadState().events as unknown as { id: string; title: string; kind: string; private?: boolean; start: string; source: string }[]
    expect(events.map((e) => e.title).sort()).toEqual(['B moved', 'C', 'Coaching'])
    const b2 = events.find((e) => e.title === 'B moved')!
    expect(b2.id).toBe(b.id)
    expect(b2.kind).toBe('workshop')
    expect(b2.private).toBe(true)
    expect(b2.start).toBe('14:00')
  })
  it('applies series links from projects and keeps linked history before the window', () => {
    const repo = fresh()
    repo.applyChanges({ upserts: { projects: [{ id: 'p', name: 'P', status: 'active', meetingSeries: ['S'] }] } })
    const base = { start: '10:00', end: '11:00', kind: 'online' as const, source: 'm365' as const }
    repo.replaceEvents('m365', [{ ...base, title: 'Old', date: '2026-09-01', externalId: 'old#2026-09-01', seriesId: 'S' }])
    expect(repo.loadState().events[0]).toMatchObject({ title: 'Old', projectId: 'p' })
    const r = repo.replaceEvents('m365', [{ ...base, title: 'New', date: '2026-10-21', externalId: 'new#2026-10-21' }], { windowFrom: '2026-10-12', keepLinkedSince: '2025-10-20' })
    expect(r).toEqual({ total: 1, kept: 0, removed: 0 })
    expect(repo.loadState().events.map((e) => e.title).sort()).toEqual(['New', 'Old'])
  })
})
