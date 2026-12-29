import { describe, expect, it } from 'vitest'
import { layoutDay, layoutLanes, layoutWithEdge } from './lanes'

const at = (id: string, start: number, end: number) => ({ id, start, end })
const layout = (...items: ReturnType<typeof at>[]) => Object.fromEntries(layoutLanes(items).map(({ item, lane, of }) => [item.id, `${lane + 1}/${of}`]))

describe('layoutLanes', () => {
  it('gives a lone item the full width, also when the next one starts as it ends', () => {
    expect(layout(at('a', 540, 600), at('b', 600, 660))).toEqual({ a: '1/1', b: '1/1' })
  })
  it('puts overlapping items side by side, whatever their order in the list', () => {
    expect(layout(at('b', 570, 630), at('a', 540, 600))).toEqual({ a: '1/2', b: '2/2' })
    expect(layout(at('a', 540, 600), at('b', 540, 600), at('c', 540, 600))).toEqual({ a: '1/3', b: '2/3', c: '3/3' })
  })
  it('reuses a lane that has become free, and starts over after the cluster', () => {
    expect(layout(at('long', 540, 720), at('b', 540, 600), at('c', 610, 660), at('later', 720, 780))).toEqual({ long: '1/2', b: '2/2', c: '2/2', later: '1/1' })
  })
  it('never lets two items share a place', () => {
    const items = Array.from({ length: 40 }, (_, i) => at(`x${i}`, (i * 37) % 300, ((i * 37) % 300) + 15 + ((i * 53) % 90)))
    const out = layoutLanes(items)
    expect(out).toHaveLength(items.length)
    for (const a of out) for (const b of out) if (a !== b && a.lane === b.lane) expect(a.item.end <= b.item.start || b.item.end <= a.item.start).toBe(true)
    for (const x of out) expect(x.lane).toBeLessThan(x.of)
  })
})

describe('layoutWithEdge', () => {
  const places = (edge: string[], ...items: ReturnType<typeof at>[]) => Object.fromEntries(layoutWithEdge(items, (x) => edge.includes(x.id)).map(({ item, left, width }) => [item.id, [left, width].map((n) => Math.round(n * 100))]))

  it('moves what only runs alongside to a narrow strip at the edge', () => {
    expect(places(['free'], at('free', 540, 720), at('a', 560, 600), at('b', 580, 640))).toEqual({ a: [0, 40], b: [40, 40], free: [80, 20] })
  })
  it('gives it the full width where nothing else is', () => {
    expect(places(['free'], at('free', 540, 600), at('a', 600, 660))).toEqual({ free: [0, 100], a: [0, 100] })
    expect(places(['f', 'g'], at('f', 540, 600), at('g', 540, 600))).toEqual({ f: [0, 50], g: [50, 50] })
  })
})

describe('layoutDay', () => {
  const places = (meetings: ReturnType<typeof at>[], tasks: ReturnType<typeof at>[]) => {
    const day = layoutDay(meetings, tasks, () => false)
    return Object.fromEntries([...day.meetings, ...day.tasks].map(({ item, left, width }) => [item.id, [left, width].map((n) => Math.round(n * 100))]))
  }
  it('gives meetings the whole width where no task is at the same time', () => {
    expect(places([at('a', 540, 600), at('b', 570, 630), at('c', 700, 760)], [at('t', 630, 660)])).toEqual({ a: [0, 50], b: [50, 50], c: [0, 100], t: [38, 62] })
  })
  it('keeps meetings left and tasks right of one line where they overlap, also through a third', () => {
    expect(places([at('a', 540, 600), at('b', 590, 660)], [at('t', 640, 700)])).toEqual({ a: [0, 30], b: [30, 30], t: [60, 40] })
    expect(places([at('a', 540, 600)], [at('t', 540, 600)])).toEqual({ a: [0, 38], t: [38, 62] })
  })
  it('shares the width by how many lie side by side, within limits', () => {
    const four = (id: string) => [1, 2, 3, 4].map((n) => at(`${id}${n}`, 540, 600))
    expect(places(four('m'), four('t'))).toMatchObject({ m1: [0, 13], t1: [50, 13] })
    expect(places([at('m', 540, 600)], four('t')).m).toEqual([0, 30])
  })
})
