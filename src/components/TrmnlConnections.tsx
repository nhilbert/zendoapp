import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@/sync/api'
import { useLocale } from '@/components/TaskBits'
import { Button, SectionLabel } from '@/components/ui'

interface Display {
  id: string
  view: 'todos' | 'schedule' | 'week'
  user: string
  /** TRMNL account that completed the installation; null until TRMNL confirmed it */
  account: string | null
  active: boolean
  createdAt: string
  lastUsedAt: string | null
}

interface TrmnlState {
  connections: Display[]
  armRequired: boolean
  armedUntil: string | null
}

const VIEW = { todos: 'trmnl.viewTodos', schedule: 'trmnl.viewSchedule', week: 'trmnl.viewWeek' } as const

/** Settings: TRMNL displays that fetch the plan (docs/trmnl.md). Not shown while TRMNL is off on the server. */
export function TrmnlConnections() {
  const { t } = useTranslation()
  const locale = useLocale()
  const [state, setState] = useState<TrmnlState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const failed = useCallback((e: unknown) => setError(t('settings.agentsError', { error: (e as Error).message })), [t])
  const load = useCallback(
    () =>
      api<TrmnlState>('/api/trmnl/connections').then(
        (r) => {
          setState(r)
          setError('')
        },
        // Off (not_found) or the server is away, which the data section says: nothing to show here.
        () => setState(null),
      ),
    [],
  )
  useEffect(() => {
    void load()
  }, [load])
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      await load()
    } catch (e) {
      failed(e)
    } finally {
      setBusy(false)
    }
  }
  if (!state) return null
  const fmt = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const disconnect = (d: Display) => {
    if (window.confirm(t('settings.trmnlDisconnectConfirm', { view: t(VIEW[d.view]) }))) void run(() => api(`/api/trmnl/connections/${encodeURIComponent(d.id)}`, { method: 'DELETE' }))
  }
  return (
    <section>
      <SectionLabel>{t('settings.trmnl')}</SectionLabel>
      <p className="mb-3 text-[13px] text-ink-2">{t('settings.trmnlHint')}</p>
      {state.armRequired && (
        <div className="mb-3 rounded-lg border border-line p-3 text-[13px]">
          <p className="mb-2 text-ink-2">{t('settings.trmnlArmHint')}</p>
          <Button disabled={busy} onClick={() => void run(() => api('/api/trmnl/arm', { method: 'POST' }))}>
            {t('settings.trmnlArmButton')}
          </Button>
          {state.armedUntil && Date.parse(state.armedUntil) > Date.now() && <p className="mt-2 text-accent">{t('settings.trmnlArmedUntil', { date: fmt(state.armedUntil) })}</p>}
        </div>
      )}
      {error && <p className="mb-2 text-[13px] text-amber">{error}</p>}
      {state.connections.length === 0 && <p className="text-[13px] text-ink-3">{t('settings.trmnlNone')}</p>}
      {state.connections.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {state.connections.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
              <div className="min-w-0">
                <div className="truncate text-ink">
                  {t(VIEW[d.view])}
                  {d.account && <span className="text-ink-2"> · {d.account}</span>}
                </div>
                <div className="text-[12px] text-ink-3">
                  {t('settings.agentsSince', { date: fmt(d.createdAt), user: d.user })} ·{' '}
                  {!d.active ? t('settings.trmnlUnconfirmed') : d.lastUsedAt ? t('settings.trmnlLastFetch', { date: fmt(d.lastUsedAt) }) : t('settings.trmnlNeverFetched')}
                </div>
              </div>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => disconnect(d)}>
                {t('settings.disconnect')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
