import { describe, expect, it } from 'vitest'
import { completes, heading } from './gestures'

describe('swipe', () => {
  it('knows its direction only once it is clear, and leaves the rest to scrolling', () => {
    expect(heading(6, 3)).toBeUndefined()
    expect(heading(14, 5)).toBe('right')
    expect(heading(-14, 5)).toBe('left')
    expect(heading(4, 14)).toBe('down')
    expect(heading(4, -14)).toBeNull()
    expect(heading(12, 11)).toBeNull()
  })
  it('is carried out when far enough or flicked, not when the finger goes back', () => {
    expect(completes(100, 0, 360)).toBe(true)
    expect(completes(60, 0, 360)).toBe(false)
    expect(completes(60, 0.8, 360)).toBe(true)
    expect(completes(20, 2, 360)).toBe(false)
    expect(completes(200, -0.5, 360)).toBe(false)
  })
})
