import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { useSync } from '@/store/useSync'
import { useHidePrivate, usePrivacy } from '@/store/visible'
import { type CheckedSnapshot, type Unusable, readSnapshot } from '@/domain/snapshot'
import { privateProjectIds } from '@/domain/visibility'
import { changeLocale } from '@/i18n'
import { PRE_SYNC_BACKUP, dismissQuarantine, importSnapshot } from '@/sync/server'
import { useLocale } from './TaskBits'
import { BackupLine } from './BackupLine'
import { useCounts } from './counts'
import { useFieldLabel } from './fieldLabels'
import { Button, SectionLabel, cx } from './ui'

function downloadJson(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** Settings → Data: state of the sync, export and import, records the server refused. */
export default function DataSection() {
  const { t } = useTranslation()
  const locale = useLocale()
  const exportData = useStore((s) => s.exportData)
  const settings = useStore((s) => s.settings)
  const loadSample = useStore((s) => s.loadSample)
  const clearAll = useStore((s) => s.clearAll)
  const sync = useSync()
  const { isHidden } = usePrivacy()
  const fileRef = useRef<HTMLInputElement>(null)
  /** a readable file, waiting for the confirmation */
  const [file, setFile] = useState<CheckedSnapshot | null>(null)
  /** what made a file unusable; named when shown, so that it follows "hide private" */
  const [refusedFile, setRefusedFile] = useState<{ unusable: Unusable[]; privateProjects: ReadonlySet<string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const today = new Date().toISOString().slice(0, 10)
  const hide = useHidePrivate()
  const counts = useCounts()
  const fieldLabel = useFieldLabel()
  const location = useLocation()
  const refusedRef = useRef<HTMLDivElement>(null)
  // The line about refused records leads to their list, also when Settings is already open.
  useEffect(() => {
    if (location.hash !== '#refused') return
    refusedRef.current?.scrollIntoView({ block: 'center' })
    refusedRef.current?.focus({ preventScroll: true })
  }, [location.hash, location.key])

  /** Which record it is and which of its fields are wrong. */
  const named = (x: Pick<Unusable, 'collection' | 'id' | 'label' | 'fields' | 'record'>, privateProjects?: ReadonlySet<string>) => {
    const inPrivate = hide && !!privateProjects?.has(String((x.record as { projectId?: unknown } | null)?.projectId ?? ''))
    const label = x.collection === 'settings' ? t('nav.settings') : inPrivate || isHidden(x.collection, x.id, x.record) ? t('privacy.private') : x.label || t('common.noTitle')
    return { label, fields: `(${[...new Set(x.fields.map((f) => fieldLabel(x.collection, f)))].join(', ')})` }
  }

  const read = async (chosen: File) => {
    setFile(null)
    setMessage(null)
    setRefusedFile(null)
    const failed = (text: string) => setMessage({ ok: false, text })
    try {
      const raw = JSON.parse(await chosen.text())
      const { problem, snapshot, unusable } = readSnapshot(raw)
      if (problem === 'newer_version') failed(t('settings.importNewer'))
      else if (problem === 'duplicate_ids') failed(t('settings.importDuplicates'))
      else if (problem === 'invalid_records') setRefusedFile({ unusable, privateProjects: privateProjectIds(raw.projects.filter(Boolean)) })
      else if (problem || !snapshot) failed(t('settings.importInvalid'))
      else setFile(snapshot)
    } catch {
      failed(t('settings.importInvalid'))
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }
  const replaceAll = async () => {
    setBusy(true)
    try {
      await importSnapshot(file!)
      changeLocale(useStore.getState().settings.locale)
      setMessage({ ok: true, text: t('settings.importDone') })
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err)
      const text =
        code === 'backup_failed'
          ? t('sync.backupFailed')
          : code === 'too_large'
            ? t('settings.importTooLarge')
            : code === 'timeout'
            ? t('settings.importTimeout')
            : code === 'service_unavailable' || code === 'login_required'
              ? t('settings.importOffline')
              : t('settings.importRefused', { error: code })
      setMessage({ ok: false, text })
    } finally {
      setBusy(false)
      setFile(null)
    }
  }
  const contents = (s: { projects: unknown[]; tasks: unknown[]; inbox: unknown[]; events: unknown[] }) => counts({ projects: s.projects.length, tasks: s.tasks.length, inbox: s.inbox.length, events: s.events.length })
  const problem = refusedFile && {
    ok: false,
    text: t('settings.importUnusable', {
      count: refusedFile.unusable.length,
      names: refusedFile.unusable
        .slice(0, 5)
        .map((u) => named(u, refusedFile.privateProjects))
        .map((n) => `${n.label} ${n.fields}`)
        .join('; '),
    }),
  }
  const shown = problem ?? message
  let preSyncBackup: string | null = null
  try {
    preSyncBackup = localStorage.getItem(PRE_SYNC_BACKUP)
  } catch {
    /* ignore */
  }

  return (
    <section>
      <SectionLabel>{t('settings.data')}</SectionLabel>
      <p className="mb-2 text-[13px] text-ink-2">{t('settings.dataHint')}</p>
      <p className={cx('mb-3 text-[13px]', sync.status === 'online' ? 'text-ink-2' : sync.status === 'connecting' ? 'text-ink-3' : 'text-amber')}>
        {t(`sync.${sync.status}`)}
        {sync.lastSync && sync.status === 'online' && (
          <span className="text-ink-3"> · {t('sync.lastSync', { time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(new Date(sync.lastSync)) })}</span>
        )}
        {sync.pending > 0 && <span className="text-ink-3"> · {t('sync.pending', { count: sync.pending })}</span>}
        {sync.unstored && <span className="block text-amber">{t('sync.unstored')}</span>}
        {sync.status === 'error' && sync.message && (
          <span className="block text-ink-3">{sync.message === 'backup_failed' ? t('sync.backupFailed') : sync.message === 'too_large' ? t('sync.tooLarge') : t('sync.errorDetail', { error: sync.message })}</span>
        )}
      </p>
      <BackupLine />
      <input ref={fileRef} type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      <div className="flex flex-wrap gap-2">
        {(sync.status === 'signin' || sync.status === 'outdated') && (
          <Button variant="primary" onClick={() => window.location.reload()}>
            {sync.status === 'signin' ? t('sync.signinShort') : t('sync.reload')}
          </Button>
        )}
        <Button onClick={() => downloadJson(JSON.stringify(exportData(), null, 2), `zendo-export-${today}.json`)}>{t('settings.export')}</Button>
        <Button disabled={busy} onClick={() => fileRef.current?.click()}>
          {t('settings.import')}
        </Button>
      </div>
      <div role="status">{shown && <p className={cx('fade-in mt-2 break-words text-[12px]', shown.ok ? 'text-accent' : 'text-rose')}>{shown.text}</p>}</div>

      {file && (
        <div className="fade-in mt-3 rounded-lg border border-line bg-surface p-3 text-[13px]">
          <p>{t('settings.importConfirm')}</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-ink-3">{file.exportedAt && !Number.isNaN(Date.parse(file.exportedAt)) ? t('settings.importFileOf', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(file.exportedAt)) }) : t('settings.importFile')}</dt>
            <dd className="tnum">{contents(file)}</dd>
            <dt className="text-ink-3">{t('settings.importCurrent')}</dt>
            <dd className="tnum">{contents(useStore.getState())}</dd>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => setFile(null)}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void replaceAll()}>
              {t('settings.importReplace')}
            </Button>
          </div>
        </div>
      )}

      {sync.quarantine.length > 0 && (
        <div id="refused" ref={refusedRef} tabIndex={-1} className="mt-4 outline-none">
          <p className="text-[13px] text-amber">{t('sync.refusedTitle', { count: sync.quarantine.length })}</p>
          <p className="mt-1 text-[12px] text-ink-3">{t('sync.refusedHint')}</p>
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {sync.quarantine.map((q) => (
              <li key={`${q.collection}:${q.id}`} className="flex items-center gap-3 py-1.5 text-[13px]">
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 break-words">{named(q).label}</span> <span className="block break-words text-ink-3">{named(q).fields}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => dismissQuarantine(q)}>
                  {t('common.remove')}
                </Button>
              </li>
            ))}
          </ul>
          {sync.missing.quarantine > 0 && <p className="mt-1 text-[12px] text-ink-3">{t('sync.listMissing', { count: sync.missing.quarantine })}</p>}
          <Button size="sm" className="mt-2" onClick={() => downloadJson(JSON.stringify(sync.quarantine, null, 2), `zendo-not-saved-${today}.json`)}>
            {t('sync.refusedDownload')}
          </Button>
        </div>
      )}
      {preSyncBackup && (
        <div className="mt-3">
          <Button variant="ghost" size="sm" onClick={() => downloadJson(preSyncBackup!, 'zendo-before-first-sync.json')}>
            {t('sync.downloadBackup')}
          </Button>
        </div>
      )}
      <div className="hidden">
        <Button
          variant="ghost"
          onClick={() => {
            if (window.confirm(t('settings.sampleConfirm'))) loadSample(settings.locale)
          }}
        >
          {t('settings.sample')}
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            if (window.confirm(t('settings.clearConfirm'))) clearAll()
          }}
        >
          {t('settings.clear')}
        </Button>
      </div>
    </section>
  )
}
