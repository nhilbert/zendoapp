import { describe, expect, it } from 'vitest'
import { TITLE_MAX, splitCapture, withOriginal } from './capture'

const LONG = 'Frau Beispiel hat angerufen und fragt nach einem Termin für den Workshop mit dem Leitungsteam, am liebsten Anfang März, Rückruf bitte vormittags unter der Nummer 0123 456789 oder per Mail'
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

describe('splitCapture', () => {
  it('takes the first line as the title and the rest as the note', () => {
    expect(splitCapture('Angebot schreiben')).toEqual({ title: 'Angebot schreiben', note: '' })
    expect(splitCapture('Angebot\n\n  - Preis\n- Umfang\n')).toEqual({ title: 'Angebot', note: '  - Preis\n- Umfang' })
    expect(splitCapture('\n\nAngebot\nPreis')).toEqual({ title: 'Angebot', note: 'Preis' })
    expect(splitCapture('  ')).toEqual({ title: '', note: '' })
  })
  it('cuts a long first line at a word and keeps the whole text in the note', () => {
    const text = `${LONG}\nzweite Zeile`
    const { title, note } = splitCapture(text)
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX)
    expect(title.endsWith('…')).toBe(true)
    expect(LONG[title.length - 1]).toBe(' ')
    expect(note).toBe(text)
  })
  it('keeps a first line of exactly the limit, and cuts one endless word without splitting a character', () => {
    const exact = 'x'.repeat(TITLE_MAX)
    expect(splitCapture(exact)).toEqual({ title: exact, note: '' })
    const emoji = 'a' + '😀'.repeat(200)
    const { title, note } = splitCapture(emoji)
    expect(title).toMatch(/^a(😀)+…$/u)
    expect(note).toBe(emoji)
  })
  it('never loses a character', () => {
    for (const text of ['a', 'a\nb', `${LONG}`, `${LONG}\n${LONG}`, `kurz\n${LONG}\n\nEnde`, 'y'.repeat(500)]) {
      const { title, note } = splitCapture(text)
      expect(squash(`${title}\n${note}`)).toContain(squash(text))
    }
  })
})

describe('withOriginal', () => {
  it('adds the original wording to the note unless it is there already', () => {
    expect(withOriginal('Angebot Jana', ['Angebot an Jana schicken'], '')).toBe('Angebot Jana')
    expect(withOriginal('Angebot Jana', ['Angebot an Jana schicken'], 'bis Freitag')).toBe('bis Freitag\n\nAngebot Jana')
    expect(withOriginal('Angebot\nPreis', ['Angebot'], 'Preis')).toBe('Preis')
    expect(withOriginal('Angebot Jana', ['Angebot Jana schicken'], '')).toBe('')
  })
  it('does not repeat a note that is part of the original', () => {
    expect(withOriginal('Jana wg. Angebot\nPreis klären', ['Jana anrufen'], 'Preis klären')).toBe('Jana wg. Angebot\nPreis klären')
  })
})
