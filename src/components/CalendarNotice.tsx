import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { type M365Status, getStatus } from '@/calendar/m365'
import { calendarNotice } from '@/domain/calendarNotice'
import { useStore } from '@/store/useStore'
import { useLocale } from '@/components/TaskBits'

const CHECK_MS = 60_000

/** Today and Week: one quiet line when the meetings shown may be out of date (src/domain/calendarNotice.ts). */
export function CalendarNotice() {
  const { t } = useTranslation()
  const locale = useLocale()
  const connectedBefore = useStore((s) => !!s.settings.calendar)
  const [seen, setSeen] = useState<{ status: M365Status; at: number } | null>(null)
  useEffect(() => {
    let gone = false
    const check = () => {
      if (document.hidden) return
      // Not configured or the server is away (the sync status says that): nothing is known, so nothing is said.
      getStatus().then(
        (status) => !gone && setSeen({ status, at: Date.now() }),
        () => !gone && setSeen(null),
      )
    }
    check()
    const timer = window.setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      gone = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  const notice = seen && calendarNotice(seen.status, connectedBefore, seen.at)
  if (!notice) return null
  return (
    <p className="mb-3 text-[12px] text-ink-3" data-testid="calendar-notice">
      <Link to="/settings" className="hover:text-ink">
        {notice === 'signIn' ? t('calendarNotice.signIn') : t('calendarNotice.stale', { time: when(seen.status.lastSync!, seen.at, locale) })}
      </Link>
    </p>
  )
}

/** "Di 08:15"; from a week on the weekday no longer says which one, so the date. */
function when(iso: string, now: number, locale: string): string {
  const d = new Date(iso)
  const day: Intl.DateTimeFormatOptions = now - d.getTime() < 6 * 86_400_000 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }
  return `${new Intl.DateTimeFormat(locale, day).format(d)} ${new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(d)}`
}
