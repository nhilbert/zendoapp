import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@/sync/api'
import { useLocale } from '@/components/TaskBits'

/** Settings → Data: when the server last wrote its daily copy, or that it could not (server/backup.ts). */
export function BackupLine() {
  const { t } = useTranslation()
  const locale = useLocale()
  const [status, setStatus] = useState<{ lastBackup: string | null; lastError: string | null } | null>(null)
  useEffect(() => {
    let gone = false
    api<{ lastBackup: string | null; lastError: string | null }>('/api/backup').then(
      (s) => !gone && setStatus(s),
      () => {}, // no server: the line above says so
    )
    return () => {
      gone = true
    }
  }, [])
  if (!status || (!status.lastBackup && !status.lastError)) return null
  const time = status.lastBackup && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(status.lastBackup))
  return (
    <p className="mb-3 text-[12px] text-ink-3" data-testid="backup-status">
      {status.lastError && <span className="block text-amber">{t('settings.backupFailed')}</span>}
      {time && t('settings.backupLast', { time })}
    </p>
  )
}
