import { describe, expect, it } from 'vitest'
import { layoutLanes } from './lanes'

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
