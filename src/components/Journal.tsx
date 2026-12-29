import { useEffect, useId, useRef, useState } from 'react'
import type { ISODate, Review } from '@/domain/types'
import { useStore } from '@/store/useStore'
import { SectionLabel, Textarea } from './ui'

interface Props {
  kind: Review['kind']
  date: ISODate
  label: string
  placeholder: string
  className?: string
}

/** The note of a day or week, the same record on Today and in the review. */
export function Journal(props: Props) {
  // A field per day: switching the day saves the old one and starts fresh with the new one.
  return <JournalField key={`${props.kind}:${props.date}`} {...props} />
}

function JournalField({ kind, date, label, placeholder, className }: Props) {
  const id = useId()
  const stored = useStore((s) => s.reviews.find((r) => r.kind === kind && r.date === date)?.notes ?? '')
  const saveReview = useStore((s) => s.saveReview)
  const [value, setValue] = useState(stored)
  const latest = useRef(value)
  // What the field last loaded or saved: only text typed here since then is written.
  const base = useRef(stored)
  const edit = (v: string) => {
    latest.current = v
    setValue(v)
  }
  const persist = () => {
    // only real changes – visiting a day must not create an empty review
    if (latest.current === base.current) return
    base.current = latest.current
    saveReview(kind, date, latest.current)
  }
  // A change from elsewhere shows at once, unless there is unsaved text here.
  useEffect(() => {
    if (latest.current !== base.current) return
    base.current = stored
    edit(stored)
  }, [stored])
  // Saved shortly after typing stops, and when the day, the page or the tab is left – not only on blur.
  useEffect(() => {
    const timer = window.setTimeout(persist, 800)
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
      <Textarea id={id} value={value} onChange={(e) => edit(e.target.value)} onBlur={persist} placeholder={placeholder} className={className} />
    </div>
  )
}
