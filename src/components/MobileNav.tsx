import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { BookOpen, CalendarRange, Columns3, Eye, EyeOff, Folder, Inbox, ListChecks, MoreHorizontal, Plus, Settings, Sun } from 'lucide-react'
import { useUi } from '@/store/useUi'
import { useStore } from '@/store/useStore'
import { useSync } from '@/store/useSync'
import UndoLine from './UndoLine'
import SyncNotice, { useSyncTrouble } from './SyncNotice'
import { useBack } from './back'
import { Handle, cx, useSwipeAway } from './ui'

const MORE = [
  { to: '/week', key: 'nav.week', icon: CalendarRange },
  { to: '/clarify', key: 'nav.clarify', icon: ListChecks },
  { to: '/board', key: 'nav.board', icon: Columns3 },
  { to: '/review', key: 'nav.review', icon: BookOpen },
  { to: '/settings', key: 'nav.settings', icon: Settings },
] as const

/** Bottom navigation for small screens: the four things done on the go, plus a calm "more" sheet. */
export default function MobileNav() {
  const { t } = useTranslation()
  const location = useLocation()
  const openCapture = useUi((s) => s.openCapture)
  const trouble = useSyncTrouble()
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => setMoreOpen(false), [location.key])
  // The bar grows with the lines above its buttons; the page and the sheet leave that much room.
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = document.documentElement
    const observer = new ResizeObserver(() => root.style.setProperty('--bottom-bar', `${bar.current?.offsetHeight ?? 0}px`))
    observer.observe(bar.current!)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--bottom-bar')
    }
  }, [])
  const inMore = MORE.some((m) => location.pathname.startsWith(m.to))

  // From the sheet a page takes the sheet's place in the history; to the page one is on, the sheet only closes.
  const goes = (to: string) => ({
    replace: moreOpen,
    onClick: (e: MouseEvent) => {
      if (!moreOpen) return
      if (to === location.pathname) e.preventDefault()
      setMoreOpen(false)
    },
  })

  const tab = (isActive: boolean) =>
    cx('flex min-w-0 flex-1 flex-col items-center gap-0.5 pt-2 pb-1 text-[11px] transition-colors', isActive ? 'text-ink' : 'text-ink-3')

  return (
    <>
      {moreOpen && <MoreSheet goes={goes} onClose={() => setMoreOpen(false)} />}
      <div ref={bar} className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <UndoLine className="absolute inset-x-4 bottom-full mb-2 rounded-full border border-line bg-surface px-4 py-2" />
        <SyncNotice troubleOnly className="border-b border-line px-4 py-1.5" />
        <nav className="flex">
          <NavLink to="/today" {...goes('/today')} className={({ isActive }) => tab(isActive)}>
            <Sun size={20} strokeWidth={1.75} />
            {t('nav.today')}
          </NavLink>
          <NavLink to="/inbox" {...goes('/inbox')} className={({ isActive }) => tab(isActive)}>
            <Inbox size={20} strokeWidth={1.75} />
            {t('nav.inbox')}
          </NavLink>
          <button type="button" onClick={openCapture} aria-label={t('capture.button')} className="flex flex-1 items-center justify-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-ink shadow-[var(--shadow)]">
              <Plus size={22} strokeWidth={2} />
            </span>
          </button>
          <NavLink to="/projects" {...goes('/projects')} className={({ isActive }) => tab(isActive)}>
            <Folder size={20} strokeWidth={1.75} />
            {t('nav.projects')}
          </NavLink>
          <button type="button" onClick={() => setMoreOpen((o) => !o)} className={tab(inMore || moreOpen)}>
            <span className="relative">
              <MoreHorizontal size={20} strokeWidth={1.75} />
              {trouble && <span aria-hidden className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-amber" />}
            </span>
            {t('nav.more')}
          </button>
        </nav>
      </div>
    </>
  )
}

/** The other pages. "Back", a swipe down or a tap beside it close it; a page chosen here takes its place in the history. */
function MoreSheet({ onClose, goes }: { onClose: () => void; goes: (to: string) => { replace: boolean; onClick: (e: MouseEvent) => void } }) {
  const { t } = useTranslation()
  const hidePrivate = useStore((s) => !!s.settings.hidePrivate)
  const updateSettings = useStore((s) => s.updateSettings)
  const replaced = useSync((s) => s.replaced.length)
  const openReplaced = useUi((s) => s.openReplaced)
  const undoShown = useStore((s) => !!s.lastDeletion)
  const ref = useRef<HTMLDivElement>(null)
  useBack(true, onClose)
  useSwipeAway(ref, 'down', onClose)
  return (
    <div className="fixed inset-0 z-40 bg-ink/15 backdrop-blur-[2px] md:hidden" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-label={t('nav.more')}
        className={cx(
          'fade-in absolute inset-x-0 bottom-0 max-h-full overflow-y-auto overscroll-contain rounded-t-2xl border-t border-line bg-surface px-4 pt-3 shadow-[var(--shadow)]',
          undoShown ? 'pb-[calc(var(--bottom-bar)+3.75rem)]' : 'pb-[calc(var(--bottom-bar)+1rem)]',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <Handle className="mb-3" />
        <nav className="flex flex-col">
          {MORE.map(({ to, key, icon: Icon }) => (
            <NavLink key={to} to={to} {...goes(to)} className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-3 text-[15px]', isActive ? 'bg-surface-2 text-ink' : 'text-ink-2')}>
              <Icon size={18} strokeWidth={1.75} className="text-ink-3" />
              {t(key)}
            </NavLink>
          ))}
        </nav>
        <button
          type="button"
          onClick={() => updateSettings({ hidePrivate: !hidePrivate })}
          className={cx('mt-2 flex w-full items-center gap-3 rounded-lg px-3 py-3 text-[15px]', hidePrivate ? 'text-ink' : 'text-ink-2')}
        >
          {hidePrivate ? <EyeOff size={18} strokeWidth={1.75} className="text-ink-3" /> : <Eye size={18} strokeWidth={1.75} className="text-ink-3" />}
          {hidePrivate ? t('privacy.hidden') : t('privacy.visible')}
        </button>
        {replaced > 0 && (
          <button type="button" onClick={openReplaced} className="touch-row w-full px-3 pt-2 text-left text-[13px] text-ink-3">
            {t('sync.replacedShort', { count: replaced })}
          </button>
        )}
      </div>
    </div>
  )
}
