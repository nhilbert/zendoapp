import { useEffect } from 'react'
import { NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { BookOpen, CalendarRange, Columns3, Eye, EyeOff, Folder, Inbox, ListChecks, Settings, Sun } from 'lucide-react'
import { useUi } from '@/store/useUi'
import { useStore } from '@/store/useStore'
import QuickCapture from './QuickCapture'
import TaskDrawer from './TaskDrawer'
import EventDialog from './EventDialog'
import SyncConflictDialog from './SyncConflictDialog'
import ReplacedDialog from './ReplacedDialog'
import MobileNav from './MobileNav'
import { isStep } from '@/domain/undo'
import { closeTop, panelOpen, useBackOnNavigation } from './back'
import SyncNotice from './SyncNotice'
import UndoLine from './UndoLine'
import { Kbd, cx, isTyping, modalOpen } from './ui'

const NAV = [
  { to: '/today', key: 'nav.today', icon: Sun, shortcut: 't' },
  { to: '/week', key: 'nav.week', icon: CalendarRange, shortcut: 'w' },
  { to: '/inbox', key: 'nav.inbox', icon: Inbox, shortcut: 'i' },
  { to: '/clarify', key: 'nav.clarify', icon: ListChecks, shortcut: 'c' },
  { to: '/projects', key: 'nav.projects', icon: Folder, shortcut: 'p' },
  { to: '/board', key: 'nav.board', icon: Columns3, shortcut: 'b' },
  { to: '/review', key: 'nav.review', icon: BookOpen, shortcut: 'r' },
] as const

/** How long a deletion can be undone. */
const UNDO_MS = 30_000

export default function AppShell() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // Focus mode (/focus/:id): no navigation, only the project – capture and dialogs stay available.
  const focus = useLocation().pathname.startsWith('/focus/')
  useBackOnNavigation()
  const openCapture = useUi((s) => s.openCapture)
  const hidePrivate = useStore((s) => !!s.settings.hidePrivate)
  const updateSettings = useStore((s) => s.updateSettings)
  const lastDeletion = useStore((s) => s.lastDeletion)
  useEffect(() => {
    if (!lastDeletion) return
    const id = window.setTimeout(() => useStore.getState().forgetDeletion(), UNDO_MS)
    return () => window.clearTimeout(id)
  }, [lastDeletion])
  // Moves and ticks do not: a key pressed next (Space to scroll) would take them back.
  // Whoever deleted something with the focus on it (its row, its drawer) goes on at "Undo", unless the list has a next row.
  useEffect(
    () =>
      useStore.subscribe((s, before) => {
        if (!s.lastDeletion || isStep(s.lastDeletion) || s.lastDeletion === before.lastDeletion || document.activeElement === document.body) return
        window.setTimeout(() => {
          if (document.activeElement === document.body) [...document.querySelectorAll<HTMLElement>('[data-undo]')].find((b) => b.getClientRects().length > 0)?.focus({ preventScroll: true })
        })
      }),
    [],
  )
  const togglePrivate = () => updateSettings({ hidePrivate: !useStore.getState().settings.hidePrivate })

  useEffect(() => {
    let pendingGo = false
    let timer: number | undefined
    // The field someone is typing in can go away under their hands (a new day, a change from elsewhere):
    // the rest of the word is not meant as shortcuts.
    let typed: { field: Element; at: number } | null = null
    const onPointer = () => (typed = null)
    const onKey = (e: KeyboardEvent) => {
      const letter = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey
      if (isTyping(e.target)) typed = letter ? { field: e.target as Element, at: Date.now() } : null
      else if (letter && typed && !typed.field.isConnected && Date.now() - typed.at < 2_000) {
        typed.at = Date.now()
        e.preventDefault()
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z') {
        // in a field the browser undoes the typing
        if (isTyping(e.target) || modalOpen() || !useStore.getState().lastDeletion) return
        e.preventDefault()
        useStore.getState().undoDeletion()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        closeTop()
        return
      }
      if (isTyping(e.target)) return
      if (e.key !== 'h' && modalOpen()) return
      if (pendingGo) {
        pendingGo = false
        const hit = NAV.find((n) => n.shortcut === e.key)
        if (hit) {
          e.preventDefault()
          navigate(hit.to, { replace: panelOpen() })
        }
        return
      }
      if (e.key === 'g') {
        pendingGo = true
        window.clearTimeout(timer)
        timer = window.setTimeout(() => (pendingGo = false), 1500)
        return
      }
      if (e.key === 'n') {
        e.preventDefault()
        openCapture()
        return
      }
      if (e.key === 'h') {
        e.preventDefault()
        togglePrivate()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
      window.clearTimeout(timer)
    }
  }, [navigate, openCapture]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex min-h-dvh">
      {!focus && (
        <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line px-4 py-7 md:flex">
          <div className="mb-8 flex items-center gap-2 px-2">
            <span className="inline-block h-3 w-3 rounded-full border-[2.5px] border-accent" />
            <span className="text-[15px] font-medium tracking-[-0.01em]">{t('app.name')}</span>
          </div>
          <nav className="flex flex-col gap-0.5">
            {NAV.map(({ to, key, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cx(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[14px] transition-colors',
                    isActive ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                  )
                }
              >
                <Icon size={16} strokeWidth={1.75} className="text-ink-3" />
                {t(key)}
              </NavLink>
            ))}
          </nav>
          <div className="mt-auto flex flex-col gap-3 px-2.5">
            <SyncNotice />
            <UndoLine stacked />
            <button
              type="button"
              onClick={togglePrivate}
              title={t('settings.shortcutPrivate')}
              className={cx('flex items-center gap-2.5 rounded-lg py-1.5 text-[13px] transition-colors hover:text-ink', hidePrivate ? 'text-ink' : 'text-ink-3')}
            >
              {hidePrivate ? <EyeOff size={15} strokeWidth={1.75} /> : <Eye size={15} strokeWidth={1.75} />}
              {hidePrivate ? t('privacy.hidden') : t('privacy.visible')}
              <span className="ml-auto">
                <Kbd>h</Kbd>
              </span>
            </button>
            <button
              type="button"
              onClick={openCapture}
              className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              {t('capture.button')} <Kbd>n</Kbd>
            </button>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                cx('flex items-center gap-2.5 rounded-lg py-1.5 text-[13px] transition-colors', isActive ? 'text-ink' : 'text-ink-3 hover:text-ink')
              }
            >
              <Settings size={15} strokeWidth={1.75} />
              {t('nav.settings')}
            </NavLink>
          </div>
        </aside>
      )}
      <main className={cx('min-w-0 flex-1 px-4 pt-5 md:px-12', focus ? 'pb-10 md:py-8' : 'pb-[max(calc(5.5rem+env(safe-area-inset-bottom)),calc(var(--bottom-bar,0px)+1.5rem))] md:py-10')}>
        <Outlet />
        {/* a new page starts at its top; back returns to where one was */}
        <ScrollRestoration />
      </main>
      {!focus && <MobileNav />}
      {focus && (
        <div className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 z-30 flex max-w-[calc(100vw-2rem)] flex-col items-start gap-2 md:max-w-xs">
          <UndoLine className="max-w-full rounded-full border border-line bg-surface px-3 py-1.5" />
          <SyncNotice className="rounded-full border border-line bg-surface px-3 py-1.5" />
        </div>
      )}
      <QuickCapture />
      <TaskDrawer />
      <EventDialog />
      <SyncConflictDialog />
      <ReplacedDialog />
    </div>
  )
}
