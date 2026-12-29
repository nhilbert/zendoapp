import { NavLink } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useSync } from '@/store/useSync'
import { useUi } from '@/store/useUi'
import { cx } from './ui'

/** Something keeps changes from reaching the server, or needs a decision: shown until it is over. */
export function useSyncTrouble(): boolean {
  return useSync((s) => (s.status !== 'online' && s.status !== 'connecting') || s.quarantine.length > 0 || s.unstored)
}

/**
 * Server trouble (offline, browser only, sign-in expired, cannot save, new version) records the server refused
 * and changes this browser has no room for stay visible: in the sidebar, in focus mode and above the bottom navigation. Below it, quietly, the changes a
 * sync merge replaced.
 */
export default function SyncNotice({ className, troubleOnly = false }: { className?: string; troubleOnly?: boolean }) {
  const { t } = useTranslation()
  const status = useSync((s) => s.status)
  const refused = useSync((s) => s.quarantine.length)
  const unstored = useSync((s) => s.unstored)
  const replaced = useSync((s) => s.replaced.length)
  const openReplaced = useUi((s) => s.openReplaced)
  const amber = 'text-left text-[12px] text-amber hover:underline'
  const trouble =
    status === 'offline' || status === 'local' || status === 'error' ? (
      <NavLink to="/settings" className={amber}>
        {t(`sync.${status}Short`)}
      </NavLink>
    ) : status === 'signin' || status === 'outdated' ? (
      <button type="button" onClick={() => window.location.reload()} title={t(`sync.${status}`)} className={amber}>
        {t(`sync.${status}Short`)}
      </button>
    ) : null
  const showReplaced = replaced > 0 && !troubleOnly
  const empty = !trouble && !refused && !unstored && !showReplaced
  // The live region stays in the page, so that a screen reader announces what appears in it.
  return (
    <div role="status" className={cx('flex flex-col items-start gap-1', !empty && className)}>
      {trouble}
      {unstored && (
        <NavLink to="/settings" className={amber}>
          {t('sync.unstoredShort')}
        </NavLink>
      )}
      {refused > 0 && (
        <NavLink to="/settings#refused" className={amber}>
          {t('sync.refusedShort', { count: refused })}
        </NavLink>
      )}
      {showReplaced && (
        <button type="button" onClick={openReplaced} className="text-left text-[12px] text-ink-3 hover:text-ink hover:underline">
          {t('sync.replacedShort', { count: replaced })}
        </button>
      )}
    </div>
  )
}
