import { type MouseEvent, useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

/**
 * "Back" (the button, or the gesture from the edge of the screen) closes what is open before it leaves the page.
 * Every open panel – task, meeting, menu, list – holds one entry in the browser's history, on top of its page's.
 * Entries carry how many panels were open (`panels`); `settle` brings history and screen together again whenever
 * one of them changed. Stepping back takes the browser a moment: never close a panel and follow a link only later;
 * both in one event is fine. Not CloseWatcher: Safari has it only from 27.3 on, and one way for all browsers is testable.
 */
const open: { close: () => void }[] = []
let timer: number | undefined
let lost: number | undefined
let waiting = false // a history.go() of ours has not arrived yet

const held = () => (window.history.state as { panels?: number } | null)?.panels ?? 0

function settle(): void {
  if (waiting) return
  const extra = held() - open.length
  if (extra > 0) {
    // closed by its button, or an entry left behind by an earlier visit, a reload or a link inside the panel
    waiting = true
    window.history.go(-extra)
    lost = window.setTimeout(arrived, 1000)
    return
  }
  // the router's own part of the state (its key and position) stays, so for the router this is the same page
  for (let n = held() + 1; n <= open.length; n++) window.history.pushState({ ...(window.history.state as object | null), panels: n }, '')
}

/** Should the step back lead nowhere (a copied tab without its history), the entry just stops counting. */
function arrived(): void {
  if (!waiting) return
  waiting = false
  window.history.replaceState({ ...(window.history.state as object | null), panels: open.length }, '')
}

/** After the current event, for what goes: a panel that closes while another opens, or while a link is followed, needs no step back. */
const settleSoon = () => {
  timer ??= window.setTimeout(() => {
    timer = undefined
    settle()
  })
}

function onPop(): void {
  const ours = waiting
  waiting = false
  window.clearTimeout(lost)
  // The topmost first. One that stays open (it asks before it throws something away) gets its entry back.
  if (!ours) for (const panel of open.slice(held()).reverse()) panel.close()
  settleSoon()
}

/** A page opened now takes the place of the panel's entry (`replace`): else "forward" would stop at an entry whose panel is gone. */
export const panelOpen = (): boolean => open.length > 0

/** Escape: the same as "back" with something open. False when nothing is. */
export function closeTop(): boolean {
  const top = open.at(-1)
  top?.close()
  return !!top
}

/** Call once, before the router starts. */
export function watchBack(): void {
  window.addEventListener('popstate', onPop)
  settleSoon()
}

/** While `isOpen`, "back" calls `close` instead of leaving the page. */
export function useBack(isOpen: boolean, close: () => void): void {
  const latest = useRef(close)
  useLayoutEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    if (!isOpen) return
    const own = { close: () => latest.current() }
    open.push(own)
    if (held() < open.length) settle() // at once: "back" may follow quickly
    return () => {
      open.splice(open.indexOf(own), 1)
      settleSoon()
    }
  }, [isOpen])
}

/** The page behind each entry of the history, as far as this visit has seen them. */
const pages: string[] = []
const position = () => (window.history.state as { idx?: number } | null)?.idx ?? 0

/** Once, in the shell. A link followed while a panel stays open: the panel moves on to the new page's entry. */
export function useBackOnNavigation(): void {
  const { key, pathname } = useLocation()
  useEffect(() => {
    pages[position()] = pathname
    settleSoon()
  }, [key, pathname])
}

/** For a link that leads up a level: straight back if that is where one came from, so that the page is as it was left. */
export function useUpLink(to: string): (e: MouseEvent) => void {
  const navigate = useNavigate()
  return (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (position() === 0 || pages[position() - 1] !== to) return
    e.preventDefault()
    void navigate(-1)
  }
}
