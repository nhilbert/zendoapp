import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { ChevronLeft, ChevronRight, Lock, MapPin, Plus, Sparkles, Video, X } from 'lucide-react'
import type { ISODate, PlanBlock, Project } from '@/domain/types'
import type { VisibleEvent } from '@/store/visible'
import { BLOCK_SIZES, BLOCK_SIZE_LABEL } from '@/domain/types'
import { addDaysISO, fmtDate, fmtHours, fmtTime, fmtWeekday, isoWeekNumber, nowHHMM, rangeISO, startOfWeekISO } from '@/domain/dates'
import { blocksOn, dayCapacity, eventsOn, isBlocking, isOverplanned, tasksDueOn, visibleBlocks, type DayCapacity } from '@/domain/selectors'
import { useStore } from '@/store/useStore'
import { CalendarNotice } from '@/components/CalendarNotice'
import { useCountedBlocks, useVisibleBlocks, useVisibleEvents, useVisibleProjects, useVisibleTasks } from '@/store/visible'
import { useUi } from '@/store/useUi'
import { Draggable, Droppable, collision, useDndAccessibility, useDndSensors } from '@/components/dnd'
import { Button, IconButton, PageHeader, cx, removeRow, useIsPhone } from '@/components/ui'
import { ProjectDot, projectVars, useLocale, useProjectMap } from '@/components/TaskBits'
import { useToday } from '@/components/useNow'
import { type ProposedBlock, fitProposal } from '@/ai/week'
import { aiErrorText } from '@/ai/errors'
import { proposeWeek } from '@/ai'
import { NotConfigured } from '@/sync/api'

const CHORES = 'chores'
const MEETING = 'meeting'

type Proposed = ProposedBlock & { key: string }
type ProposalState = { status: 'loading' } | { status: 'ready'; summary: string; blocks: Proposed[]; dropped: number } | { status: 'error'; message: string }

export default function WeekPage() {
  const { t } = useTranslation()
  const locale = useLocale()
  // null: the current week, which follows to the next one; a week chosen by hand stays
  const [picked, setPicked] = useState<ISODate | null>(null)
  const [active, setActive] = useState<{ type: 'proj' | 'block'; id: string } | null>(null)
  const today = useToday()
  const thisWeek = startOfWeekISO(today)
  const start = picked ?? thisWeek
  const move = (days: number) => {
    const next = addDaysISO(start, days)
    setPicked(next === thisWeek ? null : next)
  }
  const weeks = [rangeISO(start, 7), rangeISO(addDaysISO(start, 7), 7)]

  const projects = useVisibleProjects()
  const blocks = useVisibleBlocks()
  const addBlock = useStore((s) => s.addBlock)
  const updateBlock = useStore((s) => s.updateBlock)
  const projectMap = useProjectMap()
  const sensors = useDndSensors()
  const activeProjects = projects.filter((p) => p.status === 'active')
  const isPhone = useIsPhone()
  const appLocale = useStore((s) => s.settings.locale)
  const hidePrivate = useStore((s) => !!s.settings.hidePrivate)
  const settings = useStore((s) => s.settings)
  const allBlocks = useStore((s) => s.blocks)
  const allProjects = useStore((s) => s.projects)
  const tasks = useVisibleTasks()
  const events = useVisibleEvents()

  // AI proposal for the visible two weeks: shown as dashed blocks until applied or discarded.
  const [proposal, setProposal] = useState<ProposalState | null>(null)
  const request = useRef(0)
  useEffect(() => {
    // A proposal belongs to the visible range and to what was shown when it was asked for: one made with
    // private projects (blocks and summary may name them) must not survive "hide private". Late answers are ignored.
    request.current += 1
    setProposal(null)
  }, [start, hidePrivate])
  const propose = async () => {
    const mine = ++request.current
    setProposal({ status: 'loading' })
    try {
      const r = await proposeWeek({ start, days: 14, today, now: nowHHMM(), locale: appLocale, includePrivate: !hidePrivate })
      if (mine === request.current) setProposal({ status: 'ready', summary: r.summary, dropped: r.dropped, blocks: r.blocks.map((b, i) => ({ ...b, key: String(i) })) })
    } catch (err) {
      if (mine === request.current) setProposal({ status: 'error', message: err instanceof NotConfigured ? t('clarify.ai.noKey') : t('week.proposalError', { message: aiErrorText(err, t) }) })
    }
  }
  // Checked again against the current plan with the server's rules, so what is shown is what Apply adds:
  // no second block after a drag, nothing for a project archived or deleted since, nothing over capacity.
  const fitted =
    proposal?.status === 'ready'
      ? fitProposal(proposal, {
          today,
          now: nowHHMM(),
          dates: rangeISO(start, 14).filter((d) => d >= today),
          settings,
          projects: activeProjects,
          tasks,
          events,
          blocks: visibleBlocks(allBlocks, allProjects, false),
        })
      : null
  const proposedOn = (date: ISODate) => (fitted ? fitted.blocks.filter((b) => b.date === date) : [])
  const dropProposed = (key: string) => setProposal((p) => (p?.status === 'ready' ? { ...p, blocks: p.blocks.filter((b) => b.key !== key) } : p))
  const applyProposal = () => {
    if (!fitted) return
    for (const b of fitted.blocks) addBlock(b.date, b.projectId, b.size, b.note ?? undefined)
    setProposal(null)
  }

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id)
    setActive(id.startsWith('proj:') ? { type: 'proj', id: id.slice(5) } : { type: 'block', id: id.slice(6) })
  }
  const onDragEnd = (e: DragEndEvent) => {
    setActive(null)
    const over = e.over?.id ? String(e.over.id) : null
    if (!over?.startsWith('day:')) return
    const date = over.slice(4)
    const id = String(e.active.id)
    if (id.startsWith('proj:')) {
      const pid = id.slice(5)
      addBlock(date, pid === CHORES ? null : pid, 0.5)
    } else if (id.startsWith('block:')) {
      updateBlock(id.slice(6), { date })
    }
  }

  const weekTitle = (days: ISODate[]) =>
    `${t('week.weekLabel', { week: isoWeekNumber(days[0]) })} · ${fmtDate(days[0], locale)} – ${fmtDate(days[6], locale, { day: 'numeric', month: 'short' })}`

  return (
    <div>
      <PageHeader
        title={t('week.title')}
        subtitle={isPhone ? t('week.subtitlePhone') : t('week.subtitle')}
        right={
          <>
            <Button variant="ghost" size="sm" onClick={() => void propose()} disabled={proposal?.status === 'loading'} title={t('week.proposeTitle')}>
              <Sparkles size={14} className="text-accent" /> {t('week.propose')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setPicked(null)} disabled={start === thisWeek}>
              {t('week.thisWeek')}
            </Button>
            <IconButton label="‹" onClick={() => move(-7)}>
              <ChevronLeft size={16} />
            </IconButton>
            <IconButton label="›" onClick={() => move(7)}>
              <ChevronRight size={16} />
            </IconButton>
          </>
        }
      />
      <CalendarNotice />

      {proposal && (
        <div className="card mb-6 flex flex-col gap-3 px-4 py-3 md:flex-row md:items-start">
          <Sparkles size={15} className="mt-0.5 hidden shrink-0 text-accent md:block" />
          <div className="min-w-0 flex-1 text-[13px]">
            {proposal.status === 'loading' && <p className="text-ink-2">{t('week.proposing')}</p>}
            {proposal.status === 'error' && <p className="text-rose">{proposal.message}</p>}
            {fitted && (
              <>
                <div className="font-medium text-ink">{fitted.blocks.length ? t('week.proposalTitle', { count: fitted.blocks.length }) : t('week.proposalNone')}</div>
                {fitted.summary && <p className="mt-1 leading-relaxed text-ink-2">{fitted.summary}</p>}
                {fitted.dropped > 0 && <p className="mt-1 text-[12px] text-ink-3">{t('week.proposalDropped', { count: fitted.dropped })}</p>}
                {fitted.blocks.length > 0 && <p className="mt-1 text-[12px] text-ink-3">{t('week.proposalHint')}</p>}
              </>
            )}
          </div>
          {proposal.status !== 'loading' && (
            <div className="flex shrink-0 gap-2">
              {fitted && fitted.blocks.length > 0 && (
                <Button size="sm" variant="primary" onClick={applyProposal}>
                  {t('week.applyProposal')}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>
                {t('week.discardProposal')}
              </Button>
            </div>
          )}
        </div>
      )}

      <DndContext accessibility={useDndAccessibility()} sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        {/* Drag palette: desktop only – on phones each day has a "Block" picker instead. */}
        <div className="mb-6 hidden flex-wrap items-center gap-2 md:flex">
          <span className="mr-2 text-[11px] font-medium uppercase tracking-[0.12em] text-ink-3">{t('week.palette')}</span>
          {activeProjects.map((p) => (
            <Draggable key={p.id} id={`proj:${p.id}`} label={p.name}>
              <PaletteChip project={p} />
            </Draggable>
          ))}
          <Draggable id={`proj:${CHORES}`} label={t('week.chores')}>
            <PaletteChip project={null} />
          </Draggable>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {weeks.map((days) => (
            <section key={days[0]}>
              <h2 className="mb-3 text-[13px] font-medium text-ink-2">{weekTitle(days)}</h2>
              <div className="card divide-y divide-line overflow-hidden">
                {days.map((date) => (
                  <DayRow key={date} date={date} today={today} proposed={proposedOn(date)} onDropProposed={dropProposed} />
                ))}
              </div>
            </section>
          ))}
        </div>
        <p className="mt-4 text-[12px] text-ink-3">
          {t('week.capacityLegend')} · {t('week.clickToResize')}
        </p>

        <DragOverlay dropAnimation={null}>
          {active?.type === 'proj' ? (
            <PaletteChip project={active.id === CHORES ? null : (projectMap.get(active.id) ?? null)} />
          ) : active?.type === 'block' ? (
            (() => {
              const b = blocks.find((x) => x.id === active.id)
              return b ? <BlockChip block={b} project={b.projectId ? (projectMap.get(b.projectId) ?? null) : null} /> : null
            })()
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}

function PaletteChip({ project }: { project: Project | null }) {
  const { t } = useTranslation()
  return (
    <span style={projectVars(project?.color ?? null)} className="pc-soft inline-flex h-7 select-none items-center gap-1.5 rounded-full px-3 text-[12.5px] text-ink">
      <ProjectDot color={project?.color ?? null} size={7} />
      {project ? project.name : t('week.chores')}
    </span>
  )
}

function BlockChip({
  block,
  project,
  onCycle,
  onRemove,
  absorbed,
}: {
  block: PlanBlock
  project: Project | null
  onCycle?: () => void
  onRemove?: () => void
  absorbed?: { minutes: number; meetingMinutes: number }
}) {
  const { t } = useTranslation()
  const locale = useLocale()
  const dayCapacityHours = useStore((s) => s.settings.dayCapacityHours)
  const own = block.size * dayCapacityHours * 60
  const exceeds = absorbed && absorbed.minutes > own
  return (
    <span
      style={projectVars(project?.color ?? null)}
      title={absorbed && absorbed.meetingMinutes > 0 ? t('week.blockIncludes', { hours: fmtHours(absorbed.meetingMinutes, locale) }) : undefined}
      className="pc-soft group/blk inline-flex h-6 max-w-full pointer-coarse:h-11 select-none items-center gap-1.5 rounded-full pl-2.5 pr-1 text-[12px] text-ink"
    >
      <ProjectDot color={project?.color ?? null} size={6} />
      <span className="truncate">{project ? project.name : t('week.chores')}</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onCycle?.()
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className="touch-size tnum rounded-full px-1.5 font-medium hover:bg-surface"
        title={t('week.clickToResize')}
      >
        {BLOCK_SIZE_LABEL[block.size]}
        {exceeds && <span className="tnum ml-1 text-ink-2">· {fmtHours(absorbed.minutes, locale)}</span>}
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            removeRow(e.currentTarget, onRemove)
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className="touch-size reveal inline-flex items-center justify-center rounded-full p-0.5 text-ink-3 opacity-0 hover:text-ink group-hover/blk:opacity-100"
          aria-label={t('common.remove')}
        >
          <X size={11} />
        </button>
      )}
    </span>
  )
}

function DayRow({ date, today, proposed, onDropProposed }: { date: ISODate; today: ISODate; proposed: Proposed[]; onDropProposed: (key: string) => void }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projects = useVisibleProjects()
  const tasks = useVisibleTasks()
  const events = useVisibleEvents()
  const blocks = useVisibleBlocks()
  const settings = useStore((s) => s.settings)
  const updateBlock = useStore((s) => s.updateBlock)
  const removeBlock = useStore((s) => s.removeBlock)
  const addBlock = useStore((s) => s.addBlock)
  const openEvent = useUi((s) => s.openEvent)
  const projectMap = useProjectMap()
  const activeProjects = projects.filter((p) => p.status === 'active')

  const cap = dayCapacity(date, settings, events, useCountedBlocks(), tasks)
  const dayEvents = eventsOn(events, date)
  const dayBlocks = blocksOn(blocks, date)
  const due = tasksDueOn(tasks, date).filter((x) => x.status !== 'done')
  const dueProjects = projects.filter((p) => p.dueDate === date && (p.status === 'active' || p.status === 'planned'))
  const isToday = date === today
  const past = date < today
  const compact = !cap.isWorkDay && dayEvents.length === 0 && dayBlocks.length === 0
  const capOf = (id: string) => cap.blocks.find((b) => b.id === id)
  const cycleSize = (b: PlanBlock) => {
    const i = BLOCK_SIZES.indexOf(b.size)
    updateBlock(b.id, { size: BLOCK_SIZES[(i + 1) % BLOCK_SIZES.length] })
  }

  return (
    <Droppable id={`day:${date}`} label={`${fmtWeekday(date, locale)} ${fmtDate(date, locale)}`} className={cx('group flex gap-4 px-4 transition-colors', compact ? 'py-1.5' : 'py-3', past && 'quiet', isToday && 'bg-accent-soft/30')} overClassName="bg-accent-soft/70">
      <div className="relative w-16 shrink-0 pt-0.5 pointer-coarse:w-[88px]">
        {/* One "+" for a block or a meeting; no drag needed, so it works on phones and with the keyboard. */}
        {!compact && (
          <label className="touch-size reveal absolute right-0 top-0 flex h-5 w-5 pointer-coarse:z-[1] items-center justify-center rounded-full text-ink-3 opacity-0 transition-opacity hover:bg-surface-2 hover:text-ink focus-within:opacity-100 group-hover:opacity-100" title={t('week.add')}>
            <span className="sr-only">{t('week.add')}</span>
            <Plus size={14} aria-hidden />
            <select
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              value=""
              onChange={(e) => {
                const v = e.target.value
                if (v === MEETING) openEvent(null, { date })
                else if (v) addBlock(date, v === CHORES ? null : v, 0.5)
              }}
            >
              <option value="">{t('week.add')}</option>
              <optgroup label={t('week.addBlock')}>
                {activeProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value={CHORES}>{t('week.chores')}</option>
              </optgroup>
              <option value={MEETING}>{t('week.addMeeting')}</option>
            </select>
          </label>
        )}
        <Link to={`/today?date=${date}`} className="hit block hover:text-accent pointer-coarse:w-11">
          <div className={cx('text-[11px] uppercase tracking-wide', isToday ? 'text-accent' : 'text-ink-3')}>{fmtWeekday(date, locale)}</div>
          <div className={cx('tnum text-[18px] leading-tight', isToday ? 'font-medium text-accent' : 'text-ink')}>{Number(date.slice(8, 10))}</div>
        </Link>
        {!compact && cap.isWorkDay && <DayLoad cap={cap} shown={dayBlocks} />}
      </div>
      <div className="min-w-0 flex-1">
        {!compact && (
          <div className="flex min-h-[24px] flex-wrap items-start gap-1.5">
            {dayBlocks.map((b) => (
              <div key={b.id} data-row className="max-w-full">
                <Draggable id={`block:${b.id}`} label={(b.projectId && projectMap.get(b.projectId)?.name) || t('week.chores')} className="max-w-full">
                  <BlockChip block={b} project={b.projectId ? (projectMap.get(b.projectId) ?? null) : null} onCycle={() => cycleSize(b)} onRemove={() => removeBlock(b.id)} absorbed={capOf(b.id)} />
                </Draggable>
              </div>
            ))}
            {proposed.map((b) => (
              <ProposedChip key={b.key} block={b} project={b.projectId ? (activeProjects.find((p) => p.id === b.projectId) ?? null) : null} onRemove={() => onDropProposed(b.key)} />
            ))}
          </div>
        )}
        {dayEvents.length > 0 && (
          <ul className={cx('flex flex-col gap-0.5', !compact && 'mt-1.5')}>
            {dayEvents.map((e) => (
              <EventLine key={e.id} event={e} />
            ))}
          </ul>
        )}
        {(due.length > 0 || dueProjects.length > 0) && (
          <ul className="mt-1.5 flex flex-col gap-0.5">
            {dueProjects.map((p) => (
              <li key={p.id} className="truncate text-[12px] text-rose">
                ● {t('week.due')}: {p.name}
              </li>
            ))}
            {due.map((x) => (
              <li key={x.id} className="truncate text-[12px] text-amber">
                ● {t('week.due')}: {x.title}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Droppable>
  )
}

/**
 * The day's load under the date: a small ring (meetings grey, planned blocks in their project colour with the
 * project's own meetings darker, blocks of hidden private projects grey like meetings, the rest unplanned) and the unplanned hours next to it; amber when overplanned.
 */
function DayLoad({ cap, shown }: { cap: DayCapacity; shown: PlanBlock[] }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projectMap = useProjectMap()
  const used = cap.uncoveredMeetingMinutes + cap.blockMinutes
  const total = Math.max(cap.workMinutes, used, 1)
  const over = isOverplanned(cap)
  const stops: string[] = []
  let at = 0
  const add = (color: string, minutes: number) => {
    if (minutes <= 0) return
    const to = at + (minutes / total) * 100
    stops.push(`${color} ${at}% ${to}%`)
    at = to
  }
  const isShown = (b: { id: string }) => shown.some((x) => x.id === b.id)
  add('var(--ink-3)', cap.uncoveredMeetingMinutes + cap.blocks.reduce((sum, b) => sum + (isShown(b) ? 0 : b.minutes), 0))
  for (const b of cap.blocks.filter(isShown)) {
    const color = `var(--c-${(b.projectId && projectMap.get(b.projectId)?.color) || 'neutral'})`
    add(`color-mix(in oklab, ${color} 60%, var(--ink))`, b.meetingMinutes)
    add(color, b.minutes - b.meetingMinutes)
  }
  stops.push(`var(--surface-3) ${at}% 100%`)
  // a ring, not a disc: the mask cuts the middle out, so today's tint and the drop highlight show through
  const hole = 'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px))'
  const title = over ? t('week.overplanned') : cap.fullDay ? t('week.fullDay') : t('week.unplanned', { hours: fmtHours(cap.freeMinutes, locale) })
  return (
    <div data-testid="day-load" className={cx('tnum mt-1.5 flex items-center gap-1.5 whitespace-nowrap text-[11px]', over ? 'text-amber' : 'text-ink-3')} title={title}>
      {/* the outline sits on a wrapper: the mask would cut it off the ring itself */}
      <span aria-hidden className={cx('shrink-0 rounded-full', over && 'outline outline-[1.5px] outline-offset-1 outline-amber')}>
        <span className="block h-5 w-5 rounded-full" style={{ background: `conic-gradient(${stops.join(', ')})`, mask: hole, WebkitMask: hole }} />
      </span>
      <span className="sr-only">{title}</span>
      <span aria-hidden>{over ? `−${fmtHours(used - cap.workMinutes, locale)}` : cap.fullDay ? t('week.fullDayShort') : fmtHours(cap.freeMinutes, locale)}</span>
    </div>
  )
}

/** An AI-proposed block: dashed until applied; the reason shows on hover, the note inline. */
function ProposedChip({ block, project, onRemove }: { block: ProposedBlock; project: Project | null; onRemove: () => void }) {
  const { t } = useTranslation()
  return (
    <span
      style={projectVars(project?.color ?? null)}
      title={[block.note, block.reason].filter(Boolean).join(' – ')}
      className="pc-line inline-flex h-6 max-w-full pointer-coarse:h-11 select-none items-center gap-1.5 rounded-full border border-dashed pl-2.5 pr-1 text-[12px] text-ink-2"
    >
      <ProjectDot color={project?.color ?? null} size={6} />
      <span className="truncate">
        {project ? project.name : t('week.chores')}
        {block.note && <span className="text-ink-3"> · {block.note}</span>}
      </span>
      <span className="tnum px-1 font-medium">{BLOCK_SIZE_LABEL[block.size]}</span>
      <button type="button" onClick={onRemove} className="touch-size inline-flex items-center justify-center rounded-full p-0.5 text-ink-3 hover:text-ink" aria-label={t('common.remove')}>
        <X size={11} />
      </button>
    </span>
  )
}

function EventLine({ event }: { event: VisibleEvent }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projectMap = useProjectMap()
  const openEvent = useUi((s) => s.openEvent)
  const project = event.projectId && !event.masked ? projectMap.get(event.projectId) : null
  return (
    <li className="touch-row flex items-center gap-2">
      <button
        type="button"
        onClick={() => !event.masked && openEvent(event.id)}
        className={cx('hit flex min-w-0 flex-1 items-center gap-2 text-left text-[12.5px] text-ink-2', event.masked ? 'cursor-default' : 'hover:text-ink', !isBlocking(event) && 'quiet')}
      >
        <span className="tnum w-[88px] shrink-0 text-ink-3">{event.allDay ? t('today.allDay') : `${fmtTime(event.start, locale)}–${fmtTime(event.end, locale)}`}</span>
        {event.kind === 'online' ? <Video size={12} className="shrink-0 text-ink-3" /> : <MapPin size={12} className="shrink-0 text-ink-3" />}
        <span className={cx('truncate', event.masked && 'italic text-ink-3')}>{event.title}</span>
        {event.private && <Lock size={11} className="shrink-0 text-ink-3" />}
        {!isBlocking(event) && <span className="shrink-0 text-[10px] uppercase tracking-wide text-ink-3">{t('event.freeTag')}</span>}
        {project && <ProjectDot color={project.color} size={6} />}
      </button>
    </li>
  )
}
