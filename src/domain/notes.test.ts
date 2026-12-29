import { describe, expect, it } from 'vitest'
import { mergeTyped } from './notes'

describe('notes written in two places', () => {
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
})
