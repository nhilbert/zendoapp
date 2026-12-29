import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSync, type Side } from '@/store/useSync'
import type { TitleList } from '@/domain/snapshot'
import { useHidePrivate } from '@/store/visible'
import { resolveConflict } from '@/sync/server'
import { useLocale } from './TaskBits'
import { Button, Modal } from './ui'

/** A sentence as a button: takes a second line where the screen is narrow. */
const LONG = 'h-auto! min-h-9 whitespace-normal! py-2'

/**
 * Asks which side to keep when this browser and the server hold data that does not come from each other. The
 * server's is the suggested answer; replacing the server takes a second step.
 */
export default function SyncConflictDialog() {
  const { t } = useTranslation()
  const locale = useLocale()
  const hide = useHidePrivate()
  const status = useSync((s) => s.status)
  const conflict = useSync((s) => s.conflict)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (status !== 'conflict' || !conflict) return null
  const choose = async (choice: 'browser' | 'server') => {
    setBusy(true)
    setError(null)
    try {
      await resolveConflict(choice)
      setConfirming(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message === 'backup_failed' ? t('sync.backupFailed') : message === 'too_large' ? t('sync.conflictTooLarge') : t('sync.conflictFailed', { error: message }))
    } finally {
      setBusy(false)
    }
  }
  const line = (c: Side) => `${c.projects} ${t('nav.projects')} · ${c.tasks} ${t('project.tasks')} · ${c.inbox} ${t('nav.inbox')}`
  const last = (iso: string | null) => (iso ? t('sync.lastChange', { time: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) }) : '')
  const difference = (label: string, side: TitleList) => {
    const { count } = side
    if (!count) return null
    const titles = hide ? side.publicTitles : side.titles
    const more = count - titles.length
    return (
      <div>
        <dt className="text-ink-3">
          {label} · {count}
        </dt>
        <dd className="break-words text-ink-2">{[...titles.map((x) => x || t('common.noTitle')), ...(more > 0 ? [t('sync.more', { count: more })] : [])].join(', ')}</dd>
      </div>
    )
  }
  return (
    <Modal open onClose={() => {}} label={t('sync.conflictTitle')} width="max-w-xl">
      <h2 className="text-[17px] font-medium">{t('sync.conflictTitle')}</h2>
      <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
        {conflict.reason === 'database' ? t('sync.conflictDatabase') : conflict.reason === 'import' ? t('sync.conflictImport') : t('sync.conflictBody')}
      </p>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-ink-3">{t('sync.inBrowser')}</dt>
        <dd className="tnum">
          {line(conflict.browser)}
          <span className="block text-ink-3">{last(conflict.browser.lastChange)}</span>
        </dd>
        <dt className="text-ink-3">{t('sync.onServer')}</dt>
        <dd className="tnum">
          {line(conflict.server)}
          <span className="block text-ink-3">{last(conflict.server.lastChange)}</span>
        </dd>
      </dl>
      <dl className="mt-3 flex flex-col gap-2 border-t border-line pt-3 text-[13px]">
        {difference(t('sync.onlyBrowser'), conflict.onlyBrowser)}
        {difference(t('sync.onlyServer'), conflict.onlyServer)}
        {difference(t('sync.different'), conflict.different)}
      </dl>
      <p className="mt-3 text-[12px] text-ink-3">{conflict.copied ? t('sync.conflictBackup') : t('sync.conflictNoBackup')}</p>
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-rose">
          {error}
        </p>
      )}
      {confirming ? (
        <div className="mt-5">
          <p className="text-[13px] text-ink-2">{t('sync.replaceServerConfirm')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => setConfirming(false)}>
              {t('common.back')}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void choose('browser')}>
              {t('sync.replaceServer')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-5 flex flex-col gap-2">
          <Button variant="primary" className={LONG} disabled={busy} onClick={() => void choose('server')}>
            {t('sync.keepServer')}
          </Button>
          <Button className={LONG} disabled={busy} onClick={() => setConfirming(true)}>
            {t('sync.keepBrowser')}
          </Button>
        </div>
      )}
    </Modal>
  )
}
