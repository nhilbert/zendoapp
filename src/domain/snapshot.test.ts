import { describe, expect, it } from 'vitest'
import { STORE_VERSION } from './migrations.ts'
import { buildSampleData } from './sample.ts'
import { type Lists, compareSides, joinNotes, lastChangeOf, mergeTyped, readSnapshot, reconcile, reviewId, sameContent, sharesHistory } from './snapshot.ts'

const empty = (over: Partial<Lists> = {}): Lists => ({ inbox: [], projects: [], tasks: [], events: [], blocks: [], reviews: [], ...over })

describe('reconcile', () => {
  it('frees tasks and meetings of a missing project, keeps their status, drops its blocks', () => {
    const p = { id: 'p' }
    const fine = { id: 't0', title: 'ok', projectId: 'p', status: 'next' }
    const r = reconcile(empty({
      projects: [p],
      tasks: [fine, { id: 't1', title: 'lost', projectId: 'gone', status: 'next' }, { id: 't2', title: 'chore', projectId: null, status: 'todo' }],
      events: [{ id: 'e1', title: 'Meeting', projectId: 'gone' }, { id: 'e2', title: 'none' }],
      blocks: [{ id: 'b1', projectId: 'gone' }, { id: 'b2', projectId: 'p' }, { id: 'b3', projectId: null }],
    }))
    expect(r.data.tasks[0]).toBe(fine)
    expect(r.data.tasks[1]).toEqual({ id: 't1', title: 'lost', projectId: null, status: 'next' })
    expect(r.data.events[0].projectId).toBeNull()
    expect(r.data.blocks.map((b) => b.id)).toEqual(['b2', 'b3'])
    expect(r.detached.map((d) => [d.collection, d.id, d.projectId])).toEqual([['tasks', 't1', 'gone'], ['events', 'e1', 'gone']])
    expect(r.removedBlocks).toBe(1)
    expect(reconcile(r.data)).toMatchObject({ data: r.data, detached: [], removedBlocks: 0, joinedReviews: 0 })
  })
  it('joins several notes of one day under a fixed id, the earlier text first, and leaves the week alone', () => {
    const day = (id: string, notes: string, updatedAt: string) => ({ id, kind: 'daily', date: '2026-10-19', notes, updatedAt })
    const r = reconcile(empty({ reviews: [day('b', 'evening', '2026-10-19T18:00:00.000Z'), day('a', 'morning', '2026-10-19T08:00:00.000Z'), { id: 'w', kind: 'weekly', date: '2026-10-19', notes: 'week', updatedAt: '' }] }))
    expect(r.data.reviews).toEqual([
      { id: 'daily:2026-10-19', kind: 'daily', date: '2026-10-19', notes: 'morning\n\nevening', updatedAt: '2026-10-19T18:00:00.000Z' },
      { id: 'weekly:2026-10-19', kind: 'weekly', date: '2026-10-19', notes: 'week', updatedAt: '' },
    ])
    expect(r.joinedReviews).toBe(1)
    expect(reconcile(r.data).data.reviews).toEqual(r.data.reviews)
  })
  it('mergeTyped keeps what both sides added to a note, once', () => {
    expect(mergeTyped('alt', 'alt x', 'alt\n+ Handy')).toBe('alt x\n\n+ Handy')
    expect(mergeTyped('alt', 'alt x', 'neu')).toBe('neu\n\nx')
    expect(mergeTyped('', 'hier', 'dort')).toBe('hier\n\ndort')
    // short additions that happen to occur in the other text are not lost
    expect(mergeTyped('alt', 'alt jagen', 'alt ja')).toBe('alt jagen')
    expect(mergeTyped('alt', 'alt morgen jagen', 'alt ja')).toBe('alt morgen jagen\n\nja')
    // changed on one side only, or the same on both
    expect(mergeTyped('alt', 'alt', 'neu')).toBe('neu')
    expect(mergeTyped('alt', 'neu', 'alt')).toBe('neu')
    expect(mergeTyped('alt', 'neu', 'neu')).toBe('neu')
    // a word that goes on is no addition of its own
    expect(mergeTyped('alt', 'alt x', 'alternativ')).toBe('alternativ\n\nx')
  })
  it('joinNotes repeats nothing', () => {
    expect(joinNotes('a', 'a b')).toBe('a b')
    expect(joinNotes('a b', 'a')).toBe('a b')
    expect(joinNotes('', 'x')).toBe('x')
    expect(joinNotes('x', ' ')).toBe('x')
    expect(joinNotes('x', 'y')).toBe('x\n\ny')
    expect(reviewId('daily', '2026-10-19')).toBe('daily:2026-10-19')
  })
})

describe('readSnapshot', () => {
  const file = () => JSON.parse(JSON.stringify({ version: STORE_VERSION, exportedAt: '2026-10-20T08:00:00.000Z', ...buildSampleData('de'), settings: { locale: 'de' } }))
  it('reads an own export', () => {
    const f = file()
    const r = readSnapshot(f)
    expect(r.problem).toBeUndefined()
    expect(r.snapshot).toEqual(f)
  })
  it('refuses other files, newer versions, records twice and broken ones, by name', () => {
    expect(readSnapshot({}).problem).toBe('not_a_snapshot')
    expect(readSnapshot([]).problem).toBe('not_a_snapshot')
    expect(readSnapshot({ ...file(), tasks: undefined }).problem).toBe('not_a_snapshot')
    expect(readSnapshot({ ...file(), version: 99 }).problem).toBe('newer_version')
    const f = file()
    expect(readSnapshot({ ...f, inbox: [f.inbox[0], f.inbox[0]] }).problem).toBe('duplicate_ids')
    const r = readSnapshot({ ...f, tasks: [f.tasks[0], { ...f.tasks[1], status: 'later' }, { title: 'no id' }, 'text'], settings: { locale: 'fr' } })
    expect(r.problem).toBe('invalid_records')
    expect(r.unusable.map((u) => [u.collection, u.fields])).toEqual([['tasks', ['status']], ['tasks', ['id']], ['tasks', ['id', 'title']], ['settings', ['locale']]])
    expect(r.snapshot!.tasks).toHaveLength(1)
  })
  it('brings an old export to the current shape without touching the file object', () => {
    const old = { inbox: [], tasks: [], events: [], blocks: [], projects: [{ id: 'p', name: 'P', status: 'on_hold', outcome: 'Goal' }] }
    const r = readSnapshot(old)
    expect(r.problem).toBeUndefined()
    expect(r.snapshot!.projects[0]).toMatchObject({ status: 'planned', goals: [{ text: 'Goal' }] })
    expect(old.projects[0].status).toBe('on_hold')
  })
})

describe('comparing two sides', () => {
  const a = empty({ tasks: [{ id: '1', title: 'both' }, { id: '2', title: 'here' }, { id: '3', title: 'secret', private: true }], projects: [{ id: 'p', name: 'P', updatedAt: '2026-10-02T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z' }] })
  const b = empty({ tasks: [{ id: '1', title: 'both, edited' }], inbox: [{ id: '4', text: 'there' }], projects: a.projects })
  it('names what differs', () => {
    expect(compareSides(a, b)).toEqual({
      onlyBrowser: { titles: ['here', 'secret'], publicTitles: ['here'], count: 2 },
      onlyServer: { titles: ['there'], publicTitles: ['there'], count: 1 },
      different: { titles: ['both'], publicTitles: ['both'], count: 1 },
    })
    expect(compareSides(a, b, 1).onlyBrowser).toEqual({ titles: ['here'], publicTitles: ['here'], count: 2 })
  })
  it('finds the titles to show while hiding behind the private ones, and those in a private project', () => {
    const more = empty({ projects: [{ id: 'q', name: 'Q', private: true }], tasks: [{ id: '1', title: 'in q', projectId: 'q' }, { id: '2', title: 'open' }] })
    expect(compareSides(more, empty(), 1).onlyBrowser).toEqual({ titles: ['Q'], publicTitles: ['open'], count: 3 })
  })
  it('knows the last change, equal content and a shared past', () => {
    expect(lastChangeOf(a)).toBe('2026-10-02T00:00:00.000Z')
    expect(lastChangeOf(empty())).toBeNull()
    expect(sameContent(a, { ...a, events: [{ id: 'e' }] })).toBe(true)
    expect(sameContent(a, b)).toBe(false)
    expect(sharesHistory(a, b)).toBe(true)
    expect(sharesHistory(a, empty({ inbox: [{ id: 'new' }], reviews: [] }))).toBe(false)
  })
})
