import { type CSSProperties, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock, Hourglass, Lock, Repeat } from 'lucide-react'
import type { ISODate, Project, ProjectColor, Task } from '@/domain/types'
import { compareISO, fmtDate, fmtWeekday } from '@/domain/dates'
import { useStore } from '@/store/useStore'
import { type ListedTask, isTicked, tick } from '@/store/ticking'
import { useUi } from '@/store/useUi'
import { Button, Checkbox, Chip, DateInput, cx } from './ui'
import { useToday } from './useNow'

export function useLocale(): string {
  const { i18n } = useTranslation()
  return i18n.language.startsWith('de') ? 'de-DE' : 'en-GB'
}

export function projectVars(color?: ProjectColor | null): CSSProperties {
  return { '--pc': `var(--c-${color ?? 'neutral'})` } as CSSProperties
}

export function useProjectMap(): Map<string, Project> {
  const projects = useStore((s) => s.projects)
  return useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
}

export function ProjectDot({ color, size = 8, className }: { color?: ProjectColor | null; size?: number; className?: string }) {
  return <span className={cx('pc-dot inline-block shrink-0 rounded-full', className)} style={{ ...projectVars(color), width: size, height: size }} />
}

export function ProjectChip({ project, className }: { project: Project | null | undefined; className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-1.5 text-[12px] text-ink-2', className)}>
      <ProjectDot color={project?.color ?? null} />
      <span className="truncate">{project ? project.name : t('task.chore')}</span>
    </span>
  )
}

export function fmtEstimate(min: number | undefined, t: (k: 'estimate.15' | 'estimate.30' | 'estimate.60' | 'estimate.120' | 'estimate.240' | 'estimate.480') => string): string {
  switch (min) {
    case 15:
      return t('estimate.15')
    case 30:
      return t('estimate.30')
    case 60:
      return t('estimate.60')
    case 120:
      return t('estimate.120')
    case 240:
      return t('estimate.240')
    case 480:
      return t('estimate.480')
    case undefined:
      return ''
    default:
      return min >= 60 ? `${Math.round((min / 60) * 10) / 10} h` : `${min} min`
  }
}

/**
 * High priority of an open task: a short amber bar. Above the title where the row has two lines,
 * `inline` before the title where it has one. Low priority is shown by a muted title (`priorityTone`).
 */
export function PriorityBar({ task, inline, className }: { task: Task; inline?: boolean; className?: string | false }) {
  const { t } = useTranslation()
  if (task.priority !== 'high' || task.status === 'done') return null
  return <span role="img" aria-label={`${t('task.priority')}: ${t('priority.high')}`} title={`${t('task.priority')}: ${t('priority.high')}`} className={cx('rounded-full bg-amber', inline ? 'h-1 w-3 shrink-0' : 'mb-1 block h-1 w-6', className)} />
}

export function priorityTone(task: Task): string | false {
  return task.priority === 'low' && task.status !== 'done' && 'text-ink-2'
}

/**
 * The planned day: "Today" with one click (again to clear), any other day with the date field.
 * Both controls name themselves: inside a Field the caption would otherwise become the name of the chip alone.
 */
export function PlannedDateInput({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  const { t } = useTranslation()
  const today = useToday()
  const isToday = value === today
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        aria-pressed={isToday}
        aria-label={t('today.addToDay')}
        title={t('today.addToDay')}
        onClick={() => onChange(isToday ? '' : today)}
        className={cx('touch-size h-7 shrink-0 rounded-full border px-2.5 text-[12px] transition-colors', isToday ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2 hover:bg-surface-2')}
      >
        {t('common.today')}
      </button>
      <DateInput aria-label={t('task.planned')} value={value} onChange={onChange} className="min-w-0 flex-1" />
    </div>
  )
}

/** "Today" / "Tomorrow" / "Mon 21 Oct" */
export function useRelDay() {
  const { t } = useTranslation()
  const locale = useLocale()
  const today = useToday()
  return (iso: ISODate): string => {
    const diff = compareISO(iso, today)
    if (diff === 0) return t('common.today')
    const d = new Date(iso).getTime() - new Date(today).getTime()
    if (d === 86_400_000) return t('common.tomorrow')
    if (d === -86_400_000) return t('common.yesterday')
    return `${fmtWeekday(iso, locale)} ${fmtDate(iso, locale)}`
  }
}

/** hidePlanned: in a day's plan the planned date is the day itself, so its chip says nothing. */
export function TaskMeta({ task, hideProject, hidePlanned, className }: { task: Task; hideProject?: boolean; hidePlanned?: boolean; className?: string }) {
  const { t } = useTranslation()
  const projects = useProjectMap()
  const rel = useRelDay()
  const today = useToday()
  const project = task.projectId ? projects.get(task.projectId) : null
  const overdue = task.status !== 'done' && task.dueDate && compareISO(task.dueDate, today) < 0
  const dueToday = task.dueDate === today
  return (
    <div className={cx('flex flex-wrap items-center gap-1.5', className)}>
      {!hideProject && <ProjectChip project={project} className="mr-1" />}
      {task.estimateMinutes && (
        <Chip>
          <Hourglass size={11} />
          {fmtEstimate(task.estimateMinutes, t)}
        </Chip>
      )}
      {task.dueDate && (
        <Chip tone={overdue ? 'rose' : dueToday ? 'amber' : 'neutral'}>
          {overdue ? t('task.overdue') : dueToday ? t('task.dueToday') : t('task.dueOn', { date: rel(task.dueDate) })}
        </Chip>
      )}
      {!hidePlanned && task.plannedDate && task.plannedDate !== task.dueDate && (
        <Chip>
          <Clock size={11} />
          {rel(task.plannedDate)}
        </Chip>
      )}
      {(task.private || project?.private) && (
        <Chip>
          <Lock size={11} />
          {t('privacy.private')}
        </Chip>
      )}
      {task.recurrence && (
        <Chip>
          <Repeat size={11} />
          {t(`recurrence.${task.recurrence}`)}
        </Chip>
      )}
      {task.status === 'waiting' && task.waitingFor && (
        <Chip className="max-w-full">
          <span className="min-w-0 truncate">{task.waitingFor}</span>
        </Chip>
      )}
    </div>
  )
}

/** The circle that ticks an action off. The action stays in its place for a moment; tapped again it is open as before. */
export function TickBox({ task, className }: { task: ListedTask; className?: string }) {
  const { t } = useTranslation()
  return <Checkbox checked={isTicked(task)} onChange={(v) => tick(task.id, v)} label={t('task.tickOff', { title: task.title })} className={className} />
}

/** A task in a project's list: tick off, open, and – when offered – make it the next action. */
export function TaskRow({ task, onMakeNext }: { task: ListedTask; onMakeNext?: () => void }) {
  const { t } = useTranslation()
  const openTask = useUi((s) => s.openTask)
  return (
    <li className="touch-row touch-row-top group flex items-start gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface-2">
      <TickBox task={task} className="mt-[3px]" />
      <button type="button" onClick={() => openTask(task.id)} className="hit min-w-0 flex-1 text-left">
        <div className={cx('text-[14px] wrap-anywhere', isTicked(task) && 'strike')}>{task.title}</div>
        <TaskMeta task={task} hideProject className="mt-1" />
      </button>
      {onMakeNext && task.status !== 'done' && (
        <Button variant="ghost" size="sm" className="reveal opacity-0 group-hover:opacity-100" onClick={onMakeNext}>
          {t('project.makeNext')}
        </Button>
      )}
    </li>
  )
}
