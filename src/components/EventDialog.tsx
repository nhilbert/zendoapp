import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Availability, CalendarEvent, EventKind } from '@/domain/types'
import { AVAILABILITIES, EVENT_KINDS } from '@/domain/types'
import { fmtDate, fmtTime, isHHMM, isISODate, todayISO } from '@/domain/dates'
import { useStore } from '@/store/useStore'
import { usePrivacy, useProjectOptions } from '@/store/visible'
import { useUi } from '@/store/useUi'
import { safeJoinUrl } from '@/domain/meeting'
import { useLocale } from './TaskBits'
import { Button, Checkbox, Field, Input, Modal, Segmented, Select, Textarea, cx } from './ui'
import { JoinLink } from './JoinLink'

type Draft = Omit<CalendarEvent, 'id' | 'source'>
type SeriesScope = 'one' | 'series'

const EMPTY: Draft = { title: '', date: todayISO(), start: '09:00', end: '10:00', kind: 'online', availability: 'busy', location: '', joinUrl: '', projectId: null, allDay: false }

/** Date must be a real date; unless all-day, start and end must be times and end after start. */
export function isValidEventTimes(d: { date: string; start: string; end: string; allDay?: boolean }): boolean {
  if (!isISODate(d.date)) return false
  if (d.allDay) return true
  return isHHMM(d.start) && isHHMM(d.end) && d.end > d.start
}

export default function EventDialog() {
  const { t } = useTranslation()
  const locale = useLocale()
  const ui = useUi((s) => s.event)
  const close = useUi((s) => s.closeEvent)
  const existing = useStore((s) => (ui?.id ? s.events.find((e) => e.id === ui.id) : undefined))
  const projects = useStore((s) => s.projects)
  const addEvent = useStore((s) => s.addEvent)
  const updateEvent = useStore((s) => s.updateEvent)
  const deleteEvent = useStore((s) => s.deleteEvent)
  const linkSeries = useStore((s) => s.linkSeries)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const options = useProjectOptions(draft.projectId)
  const { projectName } = usePrivacy()
  /** as it was when the dialog opened: closing without saving asks only when something changed */
  const [opened, setOpened] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<SeriesScope>('series')
  const seriesProject = existing?.seriesId ? projects.find((p) => p.meetingSeries?.includes(existing.seriesId!)) : undefined

  // A fresh draft when the dialog opens (or opens another event) – not when a sync replaces the stored
  // record meanwhile, which would throw away what is being typed.
  useEffect(() => {
    if (!ui) return
    const start = (d: Draft) => {
      setDraft(d)
      setOpened(JSON.stringify(d))
    }
    setError(null)
    if (existing) {
      start({ ...existing })
      // A meeting that follows its series changes the series by default; an exception changes only itself.
      setScope((existing.projectId ?? null) === (seriesProject?.id ?? null) ? 'series' : 'one')
    } else {
      start({ ...EMPTY, date: todayISO(), ...ui.draft })
    }
  }, [ui, existing?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!ui) return null
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))
  const askScope = !!existing?.seriesId && (draft.projectId ?? null) !== (existing.projectId ?? null)

  // Title, time and place of an imported meeting belong to its calendar: the next sync would undo a change.
  const imported = !!existing && existing.source !== 'manual'

  const save = () => {
    const notes = draft.notes?.trim() || undefined
    if (imported) {
      const { kind, projectId, availability } = draft
      const own = existing.ownAvailability || (availability ?? 'busy') !== (existing.availability ?? 'busy')
      // only what is set here, so a change the calendar brought meanwhile stays
      updateEvent(existing.id, { kind, projectId, private: draft.private, notes, ...(own ? { availability, ownAvailability: true } : {}) })
      if (askScope && scope === 'series') linkSeries(existing.seriesId!, projectId ?? null)
      close()
      return
    }
    if (!draft.title.trim()) return
    if (!isValidEventTimes(draft)) {
      setError(t('event.invalidTimes'))
      return
    }
    const joinUrl = safeJoinUrl(draft.joinUrl)
    if (draft.joinUrl?.trim() && !joinUrl) {
      setError(t('event.invalidLink'))
      return
    }
    const clean = { ...(draft.allDay ? { ...draft, start: '00:00', end: '23:59' } : draft), joinUrl, notes }
    if (existing) {
      updateEvent(existing.id, clean)
      if (askScope && scope === 'series') linkSeries(existing.seriesId!, clean.projectId ?? null)
    } else addEvent(clean)
    close()
  }

  return (
    <Modal open onClose={close} unsaved={JSON.stringify(draft) !== opened} label={existing ? existing.title || t('common.noTitle') : t('event.new')}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className={cx('min-w-0 text-[16px] font-medium', !imported && 'truncate')}>{existing ? existing.title : t('event.new')}</h2>
          {existing && <JoinLink event={existing} />}
        </div>
        {imported && (
          <div className="-mt-2 text-[13px] text-ink-2">
            <p className="tnum">
              {fmtDate(existing.date, locale, { weekday: 'long', day: 'numeric', month: 'long' })} · {existing.allDay ? t('event.allDay') : `${fmtTime(existing.start, locale)}–${fmtTime(existing.end, locale)}`}
            </p>
            {existing.location && <p className="break-words">{existing.location}</p>}
            <p className="mt-1 text-[12px] text-ink-3">{existing.source === 'm365' ? t('event.fromOutlook') : t('event.fromIcs')}</p>
          </div>
        )}
        {!imported && (
          <>
            <Field label={t('event.title')}>
              <Input autoFocus value={draft.title} onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label={t('event.date')}>
                <Input type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
              </Field>
              <Field label={t('event.start')}>
                <Input type="time" step={900} value={draft.start} disabled={draft.allDay} onChange={(e) => set({ start: e.target.value })} />
              </Field>
              <Field label={t('event.end')}>
                <Input type="time" step={900} value={draft.end} disabled={draft.allDay} onChange={(e) => set({ end: e.target.value })} />
              </Field>
            </div>
          </>
        )}
        <div className="flex items-center gap-6">
          {!imported && (
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <Checkbox checked={!!draft.allDay} onChange={(v) => set({ allDay: v })} /> {t('event.allDay')}
            </label>
          )}
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <Checkbox checked={!!draft.private} onChange={(v) => set({ private: v })} /> {t('privacy.private')}
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('event.kind')}>
            <Select value={draft.kind} onChange={(e) => set({ kind: e.target.value as EventKind })}>
              {EVENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`event.kinds.${k}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('event.project')} hint={existing?.seriesId ? (seriesProject ? t('event.seriesOf', { name: projectName(seriesProject.id) }) : t('event.recurring')) : undefined}>
            <Select value={draft.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null })}>
              <option value="">{t('common.none')}</option>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {askScope && (
          <div className="-mt-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
            {t('event.applyTo')}
            <Segmented<SeriesScope>
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'one', label: t('event.applyOne') },
                { value: 'series', label: t('event.applySeries') },
              ]}
            />
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!imported && (
            <Field label={t('event.location')} hint={t('common.optional')}>
              <Input value={draft.location ?? ''} onChange={(e) => set({ location: e.target.value })} />
            </Field>
          )}
          <Field label={t('event.availability')}>
            <Select value={draft.availability ?? 'busy'} onChange={(e) => set({ availability: e.target.value as Availability })}>
              {AVAILABILITIES.map((a) => (
                <option key={a} value={a}>
                  {t(`availability.${a}`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {!imported && (
          <Field label={t('event.meetingLink')} hint={t('event.meetingLinkHint')}>
            <Input type="url" inputMode="url" placeholder="https://" value={draft.joinUrl ?? ''} onChange={(e) => set({ joinUrl: e.target.value })} />
          </Field>
        )}
        <Field label={t('event.notes')} hint={t('common.optional')}>
          <Textarea value={draft.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} className="min-h-[60px]" />
        </Field>
        {error && <p className="text-[12px] text-rose">{error}</p>}
        <div className="mt-2 flex items-center justify-between">
          {/* a calendar synced from Outlook would bring it back; a file is only read when it is imported */}
          {existing && existing.source !== 'm365' ? (
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                deleteEvent(existing.id)
                close()
              }}
            >
              {t('common.delete')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" type="submit">
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
