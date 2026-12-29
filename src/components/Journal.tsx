import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ISODate, Review } from '@/domain/types'
import { fmtDate, startOfWeekISO } from '@/domain/dates'
import { mergeTyped } from '@/domain/notes'
import { useStore } from '@/store/useStore'
import { useLocale } from './TaskBits'
import { SectionLabel, Textarea } from './ui'
import { useToday } from './useNow'

interface Props {
  kind: Review['kind']
  date: ISODate
  label: string
  placeholder: string
  className?: string
}

/** Saved this long after the last key, and while typing goes on at least this often. */
const PAUSE_MS = 800
const LATEST_MS = 5_000

/**
 * The note of a day or week, the same record on Today and in the review.
 * When midnight turns the page to the new day while someone writes, the field stays with the day it was
 * begun for, and says so, until it is left.
 */
export function Journal(props: Props) {
  const locale = useLocale()
  const today = useToday()
  const current = props.kind === 'weekly' ? startOfWeekISO(today) : today
  const [begun, setBegun] = useState<{ date: ISODate; today: ISODate } | null>(null)
  const late = !!begun && begun.today !== today && begun.date !== current && props.date === current
  const date = late ? begun.date : props.date
  // The field that takes its place gets the focus: keys typed next must not reach the page's shortcuts.
  const [focused, setFocused] = useState(false)
  return (
    // A field per day: switching the day saves the old one and starts fresh with the new one.
    <JournalField
      key={`${props.kind}:${date}`}
      {...props}
      date={date}
      label={late ? `${props.label} · ${fmtDate(date, locale, { weekday: 'short', day: 'numeric', month: 'short' })}` : props.label}
      autoFocus={focused}
      onFocus={() => {
        setFocused(true)
        if (!late) setBegun(date === current ? { date, today } : null)
      }}
      onLeave={(windowOnly) => {
        setFocused(windowOnly)
        setBegun(null)
      }}
    />
  )
}

interface FieldProps extends Props {
  autoFocus: boolean
  onFocus: () => void
  /** windowOnly: the window lost the focus, the field still has it in there */
  onLeave: (windowOnly: boolean) => void
}

function JournalField({ kind, date, label, placeholder, className, autoFocus, onFocus, onLeave }: FieldProps) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const notesIn = (s: { reviews: Review[] }) => s.reviews.find((r) => r.kind === kind && r.date === date)?.notes ?? ''
  const stored = useStore(notesIn)
  const saveReview = useStore((s) => s.saveReview)
  const [value, setValue] = useState(stored)
  const latest = useRef(value)
  // What the field last loaded or saved: only text typed here since then is written.
  const base = useRef(stored)
  const unsavedSince = useRef<number | null>(null)
  const caret = useRef<number | null>(null)
  const edit = (v: string) => {
    latest.current = v
    setValue(v)
  }
  /** A change from elsewhere shows at once; with unsaved text here, both are kept. */
  const takeIn = (theirs: string) => {
    if (theirs === base.current) return
    const typed = latest.current
    const text = mergeTyped(base.current, typed, theirs)
    base.current = theirs
    if (text === typed) return
    const el = field.current
    if (el && document.activeElement === el) caret.current = text.startsWith(typed) ? el.selectionStart : Math.max(0, text.length - (typed.length - el.selectionStart))
    edit(text)
  }
  const persist = () => {
    takeIn(notesIn(useStore.getState()))
    unsavedSince.current = null
    // only real changes – visiting a day must not create an empty review
    if (latest.current === base.current) return
    base.current = latest.current
    saveReview(kind, date, latest.current)
  }
  // The browser puts the caret at the end when the text is replaced.
  useLayoutEffect(() => {
    if (caret.current !== null) field.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [value])
  // Before the next key: one typed while the field still shows the old text would write that text back.
  useLayoutEffect(() => takeIn(stored), [stored]) // eslint-disable-line react-hooks/exhaustive-deps
  // Saved shortly after typing stops, now and then while it goes on, and when the day, the page or the tab is left.
  useEffect(() => {
    if (latest.current === base.current) return
    unsavedSince.current ??= Date.now()
    const timer = window.setTimeout(persist, Math.max(0, Math.min(PAUSE_MS, unsavedSince.current + LATEST_MS - Date.now())))
    return () => window.clearTimeout(timer)
  }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    window.addEventListener('pagehide', persist)
    return () => {
      window.removeEventListener('pagehide', persist)
      persist()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <SectionLabel>
        <label htmlFor={id}>{label}</label>
      </SectionLabel>
      <Textarea
        id={id}
        ref={field}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => edit(e.target.value)}
        onFocus={onFocus}
        onBlur={(e) => {
          persist()
          onLeave(document.activeElement === e.target)
        }}
        placeholder={placeholder}
        className={className}
      />
    </div>
  )
}
