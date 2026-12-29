import { type ComponentProps, type ReactNode, type RefObject, type SyntheticEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { isPlausibleDay } from '@/domain/dates'
import { useBack } from './back'
import { useSwipe } from './gestures'

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** Keyboard shortcuts stay quiet while the user types in a field. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

type ButtonProps = ComponentProps<'button'> & {
  variant?: 'primary' | 'default' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
}

export function Button({ variant = 'default', size = 'md', className, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors disabled:pointer-events-none disabled:opacity-40',
        'touch-size',
        size === 'sm' ? 'h-7 px-2.5 text-[13px]' : 'h-9 px-3.5 text-sm',
        variant === 'primary' && 'bg-accent text-accent-ink hover:opacity-90',
        variant === 'default' && 'border border-line bg-surface text-ink hover:bg-surface-2',
        variant === 'ghost' && 'text-ink-2 hover:bg-surface-2 hover:text-ink',
        variant === 'danger' && 'text-rose hover:bg-rose-soft',
        className,
      )}
      {...props}
    />
  )
}

export function IconButton({ className, label, ...props }: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'touch-size inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-30',
        className,
      )}
      {...props}
    />
  )
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  // Without a limit the browser takes years of six digits, which no date in Zendo can have.
  return <input className={cx('field', className)} max={props.type === 'date' ? '9999-12-31' : undefined} {...props} />
}

/**
 * A date field for records saved while typing. The browser reports 0002-10-05 while "2026" is being typed;
 * such a day stays in the field and is not passed on.
 */
export function DateInput({ value, onChange, onBlur, ...props }: Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange'> & { value: string; onChange: (date: string) => void }) {
  const [typing, setTyping] = useState<string | null>(null)
  return (
    <Input
      type="date"
      value={typing ?? value}
      onChange={(e) => {
        const day = e.target.value
        const complete = !day || isPlausibleDay(day)
        setTyping(complete ? null : day)
        if (complete) onChange(day)
      }}
      onBlur={(e) => {
        setTyping(null)
        onBlur?.(e)
      }}
      {...props}
    />
  )
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cx('field min-h-[84px] resize-y py-2 leading-relaxed', className)} {...props} />
}

export function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <select className={cx('field appearance-none pr-8', className)} {...props}>
      {children}
    </select>
  )
}

/** How far a finger may slide on a box to tick off and still mean it (px). */
const TAP_SLOP = 24
/** When anything last scrolled: a finger that stops a moving page, or moves it, ticks nothing off. */
let scrolledAt = 0
if (typeof window !== 'undefined') window.addEventListener('scroll', (e) => (scrolledAt = e.timeStamp), { capture: true, passive: true })
const stopHere = (e: SyntheticEvent) => e.stopPropagation()

export function Checkbox({
  checked,
  onChange,
  className,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  className?: string
  label?: string
}) {
  const touch = useRef<{ x: number; y: number; t: number } | null>(null)
  const tappedAt = useRef(0)
  return (
    <button
      type="button"
      role="checkbox"
      data-no-swipe
      // A drag never starts here: press and hold a little too long, and the row would be picked up instead.
      onPointerDown={stopHere}
      onMouseDown={stopHere}
      onTouchStart={(e) => {
        e.stopPropagation()
        touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp } : null
      }}
      onTouchEnd={(e) => {
        const from = touch.current
        touch.current = null
        const p = e.changedTouches[0]
        // Browsers drop a tap that slides a little. Here it counts, unless the page moved.
        if (!from || scrolledAt > from.t - 80 || Math.hypot(p.clientX - from.x, p.clientY - from.y) > TAP_SLOP) return
        if (e.cancelable) e.preventDefault()
        tappedAt.current = e.timeStamp
        onChange(!checked)
      }}
      onTouchCancel={() => (touch.current = null)}
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        if (tappedAt.current && e.timeStamp - tappedAt.current < 500) return // the click of the tap above
        onChange(!checked)
      }}
      className={cx(
        'hit hit-wide flex h-[18px] w-[18px] shrink-0 touch-pan-y items-center justify-center rounded-full border transition-colors',
        checked ? 'border-accent bg-accent text-accent-ink' : 'border-line-2 bg-surface hover:border-ink-3',
        className,
      )}
    >
      {checked && <Check size={11} strokeWidth={3} />}
    </button>
  )
}

export function Chip({ className, children, tone = 'neutral' }: { className?: string; children: ReactNode; tone?: 'neutral' | 'amber' | 'rose' | 'accent' }) {
  return (
    <span
      className={cx(
        'inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] leading-none',
        tone === 'neutral' && 'bg-surface-2 text-ink-2',
        tone === 'amber' && 'bg-amber-soft text-amber',
        tone === 'rose' && 'bg-rose-soft text-rose',
        tone === 'accent' && 'bg-accent-soft text-accent',
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-surface px-1 font-sans text-[11px] text-ink-2">
      {children}
    </kbd>
  )
}

export function PageHeader({ title, subtitle, right }: { title: ReactNode; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 md:mb-8">
      <div className="min-w-0">
        <h1 className="text-[22px] font-medium leading-tight tracking-[-0.02em] md:text-[26px]">{title}</h1>
        {subtitle && <p className="mt-1 text-[14px] text-ink-2">{subtitle}</p>}
      </div>
      {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
    </header>
  )
}

export function SectionLabel({ children, className, right }: { children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <div className={cx('mb-2 flex items-center justify-between', className)}>
      <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-ink-3">{children}</div>
      {right}
    </div>
  )
}

export function Empty({ title, body, children }: { title: ReactNode; body?: ReactNode; children?: ReactNode }) {
  return (
    <div className="fade-in flex flex-col items-center justify-center py-24 text-center">
      <p className="text-[17px] text-ink">{title}</p>
      {body && <p className="mt-1.5 max-w-sm text-[14px] text-ink-2">{body}</p>}
      {children && <div className="mt-6">{children}</div>}
    </div>
  )
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label
      className={cx('block', className)}
      onClick={(e) => {
        // A click on the caption or beside the controls activates the label's first control: fine for a
        // field (it gets the focus), wrong for a row of buttons (it would pick the first estimate or priority).
        if ((e.target as HTMLElement).closest('button,input,select,textarea,a')) return
        if (e.currentTarget.querySelector('button,input,select,textarea')?.tagName === 'BUTTON') e.preventDefault()
      }}
    >
      <span className="mb-1 block text-[12px] font-medium text-ink-2">
        {label}
        {hint && <span className="ml-1.5 font-normal text-ink-3">{hint}</span>}
      </span>
      {children}
    </label>
  )
}

/** Segmented control for small enumerations (priority, status, …). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
}: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (v: T) => void
  size?: 'sm' | 'md'
}) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            'touch-size rounded-md px-2.5 transition-colors',
            size === 'sm' ? 'h-6 text-[12px]' : 'h-7 text-[13px]',
            o.value === value ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** The dialogs that are open, the one on top last. */
const dialogs: { panel: HTMLElement; covers: boolean }[] = []

/** Keys of the page behind stay quiet while a dialog is open. */
export const dialogOpen = (): boolean => dialogs.length > 0
/** One in the middle of the screen: nothing else opens before it is closed. */
export const modalOpen = (): boolean => dialogs.some((d) => d.covers)

const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex="-1"])'

/**
 * The panel of a dialog: takes the focus when it opens (unless a field in it already did), keeps it while Tab is
 * pressed and gives it back to where it was. `label` names it for screen readers.
 */
function DialogPanel({ label, covers, className, children, as: Tag = 'div', away, onClose }: { label: string; covers: boolean; className: string; children: ReactNode; as?: 'div' | 'aside'; away: 'right' | 'down'; onClose: (() => void) | null }) {
  const ref = useRef<HTMLDivElement>(null)
  useSwipeAway(ref, away, onClose)
  // read before the first field of the dialog focuses itself
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => {
    const panel = ref.current!
    const own = { panel, covers }
    dialogs.push(own)
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || dialogs.at(-1) !== own) return
      const all = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length > 0)
      const at = document.activeElement
      const [first, last] = [all[0] ?? panel, all.at(-1) ?? panel]
      const leaving = !panel.contains(at) || at === (e.shiftKey ? first : last) || (e.shiftKey && at === panel)
      if (!leaving) return
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      dialogs.splice(dialogs.indexOf(own), 1)
      // not when the focus has moved on by itself
      if (before?.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true })
    }
  }, [before, covers])
  // A control that had the focus can go away while the dialog is open (the next step of a question).
  useEffect(() => {
    if (dialogs.at(-1)?.panel === ref.current && document.activeElement === document.body) ref.current?.focus({ preventScroll: true })
  })
  return (
    <Tag ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={cx('outline-none', className)} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </Tag>
  )
}

/** A panel that follows the finger and closes when it is swiped away; taken back, it returns to its place. */
export function useSwipeAway(ref: RefObject<HTMLElement | null>, away: 'right' | 'down', onClose: (() => void) | null): void {
  const place = (d: string, animated: boolean) => {
    const el = ref.current
    if (!el) return
    el.style.transition = animated ? 'transform 160ms ease-out' : 'none'
    el.style.transform = d && (away === 'down' ? `translateY(${d})` : `translateX(${d})`)
  }
  useSwipe(
    ref,
    onClose && {
      directions: [away],
      onMove: (d) => place(`${d}px`, false),
      onEnd: (done) => {
        if (!done) return place('', true)
        place('110%', true)
        window.setTimeout(() => {
          onClose()
          // still there: it asks before it throws something away
          window.setTimeout(() => place('', true))
        }, 160)
      },
    },
  )
}

/**
 * A dialog in the middle of the screen. "Back", Escape, a swipe down or a tap beside it close it; with `unsaved`
 * they ask first. Without onClose it stays until it is answered.
 */
export function Modal({ open, onClose, unsaved, label, children, width = 'max-w-lg', top = 'pt-4 md:pt-[12vh]' }: { open: boolean; onClose?: () => void; unsaved?: boolean; label: string; children: ReactNode; width?: string; top?: string }) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  useEffect(() => setAsking(false), [open])
  const close = () => (unsaved ? setAsking(true) : onClose?.())
  useBack(open, close)
  if (!open) return null
  return (
    <div className={cx('fixed inset-0 z-50 flex items-start justify-center bg-ink/15 px-4 backdrop-blur-[2px]', top)} onMouseDown={close}>
      <DialogPanel label={label} covers away="down" onClose={onClose ? close : null} className={cx('card fade-in max-h-[calc(100dvh-2rem)] w-full overflow-y-auto overscroll-contain p-5 shadow-[var(--shadow)]', width)}>
        {onClose && <Handle className="-mt-2.5 mb-2 md:hidden" />}
        {children}
        {asking && unsaved && (
          <div role="alert" className="sticky bottom-0 -mx-5 -mb-5 mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-5 py-3 text-[13px]">
            {t('discard.question')}
            <span className="flex gap-2">
              <Button size="sm" variant="danger" onClick={onClose}>
                {t('discard.discard')}
              </Button>
              <Button size="sm" autoFocus onClick={() => setAsking(false)}>
                {t('discard.keep')}
              </Button>
            </span>
          </div>
        )}
      </DialogPanel>
    </div>
  )
}

/** Shows that a sheet can be swiped down. */
export function Handle({ className }: { className?: string }) {
  return <div aria-hidden className={cx('mx-auto h-1 w-10 rounded-full bg-line-2', className)} />
}

export function Drawer({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  useBack(open, onClose)
  if (!open) return null
  return (
    <div className="fixed inset-0 z-40" onMouseDown={onClose}>
      <DialogPanel
        label={label}
        covers={false}
        as="aside"
        away="right"
        onClose={onClose}
        className="fade-in absolute inset-y-0 right-0 w-full touch-pan-y overflow-y-auto overscroll-contain border-l border-line bg-surface p-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-[var(--shadow)] md:w-[440px] md:p-6"
      >
        {children}
      </DialogPanel>
    </div>
  )
}

/**
 * A small per-device preference (open view, folded section) kept in localStorage. Storage can be
 * missing or blocked (private window): the value then just isn't remembered.
 */
export function useLocalState(key: string, initial: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? initial
    } catch {
      return initial
    }
  })
  const set = (next: string) => {
    setValue(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      // not remembered
    }
  }
  return [value, set]
}

/**
 * Removes a row of a list and moves the focus to the same button of the next row, or of the one before at the
 * end, so that the keyboard can go on from there. The last row leaves it to "Undo" (AppShell).
 */
export function removeRow(button: HTMLElement, remove: () => void): void {
  const row = button.closest('[data-row],li')
  const near = row?.nextElementSibling ?? row?.previousElementSibling
  const name = button.getAttribute('aria-label')
  const same = [...(near?.querySelectorAll('button') ?? [])].find((b) => b.getAttribute('aria-label') === name)
  remove()
  same?.focus({ preventScroll: true })
}

/** True while the media query matches (e.g. useMediaQuery('(max-width: 767px)') for phones). */
export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== 'undefined' && window.matchMedia(query).matches
  const [matches, setMatches] = useState(get)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setMatches(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return matches
}

export const useIsPhone = () => useMediaQuery('(max-width: 767px)')
