import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

/**
 * The one swipe of the app: rows (right and left), panels (right) and sheets (down) all use it, so they start, feel
 * and end the same way. Rules: docs/requirements.md, "Gestures".
 */
export type Direction = 'right' | 'left' | 'down'

/** The edges of the screen belong to the system (its own "back"): no swipe of ours starts there. */
export const EDGE = 24
/** Finger travel before a swipe is one; a tap may wobble that much. */
const START = 10
/** Holding still that long means picking up (dnd-kit), not swiping. */
const HOLD_MS = 250
/** Faster than this (px per ms) a short swipe counts too. */
const FLICK = 0.5

/** Released here, does the swipe do what it says? Far enough, or a clear flick; a finger on its way back takes it back. */
export function completes(distance: number, velocity: number, size: number): boolean {
  if (velocity < -0.2) return false
  return distance > Math.min(96, size * 0.35) || (distance > 40 && velocity > FLICK)
}

/** Which way a finger is going, once it is clear: undefined = not yet, null = not a swipe (scrolling, unclear). */
export function heading(dx: number, dy: number): Direction | null | undefined {
  const [ax, ay] = [Math.abs(dx), Math.abs(dy)]
  if (Math.max(ax, ay) < START) return undefined
  if (ax > ay * 1.5) return dx > 0 ? 'right' : 'left'
  return dy > ax * 1.5 ? 'down' : null
}

export interface SwipeHandlers {
  directions: Direction[]
  /** press and hold picks the element up, so a movement after that is no swipe */
  holds?: boolean
  /** the element moves with the finger; `ready`: letting go now would carry it out */
  onMove: (distance: number, direction: Direction, ready: boolean) => void
  /** carried out (direction) or taken back (null) */
  onEnd: (direction: Direction | null) => void
}

/** Something under the finger that needs the movement itself: text to select, a list that scrolls sideways, a tick box. */
function taken(target: Element, root: Element): boolean {
  if (target.closest('[data-no-swipe]')) return true
  // a field being edited: the finger may select text in it
  if (target === document.activeElement && target.matches('input,textarea')) return true
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
  }
  return false
}

/** Down closes only what is scrolled to its top; otherwise the finger scrolls. */
function scrolled(target: Element, root: Element): boolean {
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollTop > 0) return true
    if (el === root) return false
  }
  return false
}

/** Touch only: mouse and pen have drag and drop. Vertical scrolling and press-and-hold keep working. */
export function useSwipe(ref: RefObject<HTMLElement | null>, handlers: SwipeHandlers | null): void {
  const latest = useRef(handlers)
  useLayoutEffect(() => {
    latest.current = handlers
  })
  const enabled = !!handlers
  useEffect(() => {
    const root = ref.current
    if (!enabled || !root) return
    let start: { x: number; y: number; t: number; target: Element } | null = null
    let direction: Direction | null = null
    let samples: { d: number; t: number }[] = []
    let swipedAt = 0

    const distance = (p: Touch) => {
      const d = direction === 'down' ? p.clientY - start!.y : direction === 'left' ? start!.x - p.clientX : p.clientX - start!.x
      return Math.max(0, d)
    }
    const velocity = () => {
      const [a, b] = [samples[0], samples.at(-1)]
      return a && b && b.t > a.t ? (b.d - a.d) / (b.t - a.t) : 0
    }
    const size = () => (direction === 'down' ? root.offsetHeight : root.offsetWidth)
    const stop = (done: Direction | null) => {
      const was = direction
      start = direction = null
      samples = []
      if (was) latest.current?.onEnd(done)
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length > 1) return stop(null)
      const [p, target] = [e.touches[0], e.target as Element]
      if (p.clientX < EDGE || p.clientX > window.innerWidth - EDGE || taken(target, root)) return
      start = { x: p.clientX, y: p.clientY, t: e.timeStamp, target }
    }
    const onMove = (e: TouchEvent) => {
      const h = latest.current
      if (!start || !h) return
      const p = e.touches[0]
      if (!direction) {
        const going = heading(p.clientX - start.x, p.clientY - start.y)
        if (going === undefined) {
          // A sheet at its top: the browser must not begin to scroll before the direction is clear.
          if (h.directions.includes('down') && p.clientY > start.y && !scrolled(start.target, root) && e.cancelable) e.preventDefault()
          return
        }
        if (!going || !h.directions.includes(going) || (h.holds && e.timeStamp - start.t > HOLD_MS) || (going === 'down' && scrolled(start.target, root))) {
          start = null
          return
        }
        direction = going
      }
      if (e.cancelable) e.preventDefault()
      const d = distance(p)
      samples = [...samples.filter((s) => e.timeStamp - s.t < 100), { d, t: e.timeStamp }]
      h.onMove(d, direction, completes(d, 0, size()))
    }
    const onEnd = (e: TouchEvent) => {
      if (!start) return
      if (!direction) return stop(null)
      swipedAt = e.timeStamp
      const last = samples.at(-1)!
      const v = e.timeStamp - last.t < 100 ? velocity() : 0
      stop(e.type === 'touchend' && completes(last.d, v, size()) ? direction : null)
    }
    // the tap that ends a swipe must not open what is under it
    const onClick = (e: MouseEvent) => {
      if (!swipedAt || e.timeStamp - swipedAt > 400) return
      e.stopPropagation()
      e.preventDefault()
    }

    root.addEventListener('touchstart', onStart, { passive: true })
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd)
    root.addEventListener('touchcancel', onEnd)
    root.addEventListener('click', onClick, true)
    return () => {
      root.removeEventListener('touchstart', onStart)
      root.removeEventListener('touchmove', onMove)
      root.removeEventListener('touchend', onEnd)
      root.removeEventListener('touchcancel', onEnd)
      root.removeEventListener('click', onClick, true)
    }
  }, [ref, enabled])
}
