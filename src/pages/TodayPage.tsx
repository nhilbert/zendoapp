import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { ChevronLeft, ChevronRight, Lock, MapPin, Plus, Target, Video, X } from 'lucide-react'
import { BLOCK_SIZE_LABEL, type ISODate, type PlanBlock, type Task } from '@/domain/types'
import type { VisibleEvent } from '@/store/visible'
import { addDaysISO, addMinutes, compareISO, durationMinutes, fmtDate, fmtHours, fmtTime, hhmmToMinutes, isISODate, minutesToHHMM, todayISO } from '@/domain/dates'
import { type DayCapacity, blocksOn, candidatesForDay, dayCapacity, dayLoad, eventsOn, isBlocking, isOpen, leftoverTasks, projectsWithoutNextAction, safeTimes, sortByTime, sortForDay, sortTasks, tasksPlannedOn } from '@/domain/selectors'
import { useStore } from '@/store/useStore'
import { CalendarNotice } from '@/components/CalendarNotice'
import { useListedTasks, useVisibleBlocks, useVisibleEvents, useVisibleProjects, useVisibleTasks } from '@/store/visible'
import { type ListedTask, isTicked } from '@/store/ticking'
import { useUi } from '@/store/useUi'
import { Draggable, Droppable, Swipeable, collision, useDndAccessibility, useDndSensors } from '@/components/dnd'
import { Button, Chip, IconButton, SectionLabel, Segmented, cx, removeRow, useIsPhone, useLocalState } from '@/components/ui'
import { PriorityBar, ProjectDot, TaskMeta, TickBox, priorityTone, projectVars, useLocale, useProjectMap } from '@/components/TaskBits'
import { Journal } from '@/components/Journal'
import { useNow } from '@/components/useNow'
import { JoinLink } from '@/components/JoinLink'
import { joinUrlOf } from '@/domain/meeting'
import { layoutDay } from '@/domain/lanes'

const SLOT = 30 // minutes
const MIN_PX = 22 // minimum px per slot; the grid stretches to fill the viewport
const PHONE_PX = 44 // fixed slot height on phones: half an hour is as high as a finger needs (page scrolls)
const LABEL_W = 52

/** The stretch an item covers on the timeline: never less than a slot, so a short one keeps its title. */
function drawn(start: string, minutes: number) {
  const from = hhmmToMinutes(start)
  return { start: from, end: from + Math.max(SLOT, minutes) }
}

/** Side by side with whatever overlaps it. */
const shareStyle = (left: number, width: number) => ({ left: `${left * 100}%`, width: width < 1 ? `calc(${width * 100}% - 3px)` : '100%' })

export default function TodayPage() {
  const { t } = useTranslation()
  const locale = useLocale()
  const [params, setParams] = useSearchParams()
  const { today, now } = useNow()
  // a mangled ?date= falls back to today instead of breaking the page
  const asked = params.get('date')
  const date = asked && isISODate(asked) ? asked : today
  const setDate = (d: ISODate) => setParams(d === today ? {} : { date: d })
  // "Today" is the page without a date, so that it follows to the new day; a link naming today means the same.
  useEffect(() => {
    if (asked === today) setParams({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const tasks = useVisibleTasks()
  const allTasks = useListedTasks()
  const projects = useVisibleProjects()
  const events = useVisibleEvents()
  const blocks = useVisibleBlocks()
  const settings = safeTimes(useStore((s) => s.settings))
  const scheduleTask = useStore((s) => s.scheduleTask)
  const rescheduleTasks = useStore((s) => s.rescheduleTasks)
  // Folded per device, so the plan isn't followed by work that isn't meant for today.
  const [candidatesFolded, setCandidatesFolded] = useLocalState('zendo.today.candidatesFolded', '')
  const openTask = useUi((s) => s.openTask)
  const openEvent = useUi((s) => s.openEvent)
  const sensors = useDndSensors()
  const [activeId, setActiveId] = useState<string | null>(null)
  const isPhone = useIsPhone()
  const [phoneView, setPhoneView] = useState<'plan' | 'timeline'>('plan')

  const dayEvents = eventsOn(events, date)
  const planned = tasksPlannedOn(tasks, date)
  const timed = planned.filter((x) => x.plannedStart).sort(sortByTime)
  // Without a time of day the plan reads top down: high priority first, done last.
  const untimed = planned.filter((x) => !x.plannedStart).sort(sortForDay)
  const cap = dayCapacity(date, settings, events, blocks, tasks)
  // Rollover: on today, unfinished tasks from earlier days are offered once (and not repeated among the candidates).
  const leftovers = date === today ? leftoverTasks(tasks, today) : []
  const cands = candidatesForDay(date, tasks, blocks, projects, new Set(leftovers.map((x) => x.id)), allTasks)
  // All tasks count here: a hidden private next action is still the project's next action.
  const missingNext = projectsWithoutNextAction(projects, allTasks)

  // Timeline range: working hours, widened to include everything scheduled.
  const { gridStart, gridEnd } = useMemo(() => {
    let s = hhmmToMinutes(settings.workdayStart)
    let e = hhmmToMinutes(settings.workdayEnd)
    for (const ev of dayEvents.filter((x) => !x.allDay)) {
      s = Math.min(s, hhmmToMinutes(ev.start))
      e = Math.max(e, hhmmToMinutes(ev.end))
    }
    for (const x of timed) {
      s = Math.min(s, hhmmToMinutes(x.plannedStart!))
      e = Math.max(e, hhmmToMinutes(x.plannedStart!) + (x.estimateMinutes ?? 30))
    }
    return { gridStart: Math.floor(s / 60) * 60, gridEnd: Math.min(24 * 60, Math.ceil(e / 60) * 60) }
  }, [settings.workdayStart, settings.workdayEnd, dayEvents, timed])
  const slots = useMemo(() => {
    const out: string[] = []
    for (let m = gridStart; m < gridEnd; m += SLOT) out.push(minutesToHHMM(m))
    return out
  }, [gridStart, gridEnd])
  const allDayEvents = dayEvents.filter((x) => x.allDay)
  // a meeting shown as free makes room for the others: a narrow strip at the edge
  const lanes = layoutDay(
    dayEvents.filter((x) => !x.allDay).map((ev) => ({ ev, ...drawn(ev.start, durationMinutes(ev.start, ev.end)) })),
    timed.map((x) => ({ x, ...drawn(x.plannedStart!, x.estimateMinutes ?? 30) })),
    (m) => !isBlocking(m.ev),
  )

  // The timeline stretches to the available height so the day fills the screen.
  const sectionRef = useRef<HTMLElement>(null)
  const [avail, setAvail] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = sectionRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setAvail({ width: entry.contentRect.width, height: entry.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const px = isPhone ? PHONE_PX : Math.max(MIN_PX, Math.floor((avail.height - (allDayEvents.length ? 44 : 0) - 16) / Math.max(1, slots.length)))
  const height = slots.length * px
  const room = Math.max(0, avail.width - LABEL_W)
  const y = (hhmm: string) => ((hhmmToMinutes(hhmm) - gridStart) / SLOT) * px

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id).replace('task:', ''))
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null)
    const over = e.over?.id ? String(e.over.id) : null
    const id = String(e.active.id).replace('task:', '')
    if (!over) return
    if (over.startsWith('slot:')) scheduleTask(id, date, over.slice(5))
    else if (over === 'untimed') scheduleTask(id, date)
    else if (over === 'next-day') postpone(id)
    else if (over === 'unplan') unplan(id)
  }
  // Off the day: back to the lists, or on to the day after (time of day dropped, as in the rollover).
  const unplan = (id: string) => rescheduleTasks([id], undefined)
  const postpone = (id: string) => rescheduleTasks([id], addDaysISO(date, 1))
  const laterLabel = date === today ? t('swipe.tomorrow') : t('swipe.nextDay')
  const activeTask = activeId ? tasks.find((x) => x.id === activeId) : undefined

  const title = fmtDate(date, locale, { weekday: 'long', day: 'numeric', month: 'long' })

  const load = dayLoad(date, { today, now }, settings, events, tasks)

  return (
    // The context spans the header too: › is a drop target (next day).
    <DndContext accessibility={useDndAccessibility()} sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <div className="flex flex-col md:h-[calc(100dvh-5rem)] md:min-h-[520px]">
        {/* On phones the controls (day switcher, list/timeline) stack top right, and the capacity line gets its own
            full-width row, so it never wraps next to them. On desktop it sits under the title. */}
        <header className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 md:mb-6 md:gap-x-6">
          <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-2 self-start">
            <h1 className="text-[22px] font-medium leading-tight tracking-[-0.02em] md:text-[26px]">{date === today ? t('today.title') : title}</h1>
            {date === today && <span className="text-[14px] text-ink-3">{title}</span>}
          </div>
          <p className="tnum col-span-2 mt-1 whitespace-nowrap text-[13px] text-ink-2 md:col-span-1 md:col-start-1 md:row-start-2" title={date === today ? t('today.loadTitle') : undefined}>
            {t('today.load', { meetings: fmtHours(load.meetings, locale), planned: fmtHours(load.planned, locale) })} ·{' '}
            {load.over > 0 ? <span className="text-amber">{t('today.over', { hours: fmtHours(load.over, locale) })}</span> : t('today.free', { hours: fmtHours(load.free, locale) })}
          </p>
          <div className="col-start-2 row-start-1 flex flex-col items-end gap-2 md:row-span-2 md:self-end">
            <div className="flex items-center gap-1">
              {date !== today && (
                <Button variant="ghost" size="sm" onClick={() => setDate(today)}>
                  {t('common.today')}
                </Button>
              )}
              <IconButton label="‹" onClick={() => setDate(addDaysISO(date, -1))}>
                <ChevronLeft size={16} />
              </IconButton>
              {/* dropping a planned task on › moves it to the next day */}
              <Droppable id="next-day" label={fmtDate(addDaysISO(date, 1), locale, { weekday: 'long', day: 'numeric', month: 'long' })} className="rounded-md" overClassName="bg-accent-soft [&>button]:text-ink">
                <IconButton label="›" onClick={() => setDate(addDaysISO(date, 1))}>
                  <ChevronRight size={16} />
                </IconButton>
              </Droppable>
            </div>
            <div className="md:hidden">
              <Segmented<'plan' | 'timeline'>
                size="sm"
                value={phoneView}
                onChange={setPhoneView}
                options={[
                  { value: 'plan', label: t('today.viewList') },
                  { value: 'timeline', label: t('today.viewTimeline') },
                ]}
              />
            </div>
          </div>
        </header>
        <CalendarNotice />

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-8 md:grid-cols-2 md:gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:grid-cols-[minmax(0,1fr)_360px] xl:gap-12">
          {/* Timeline */}
          <section ref={sectionRef} className={cx('min-h-0 overflow-x-hidden pr-1 pt-2 md:block md:overflow-y-auto', phoneView === 'timeline' ? 'block' : 'hidden')}>
            {allDayEvents.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2" style={{ paddingLeft: LABEL_W }}>
                {allDayEvents.map((ev) => (
                  <button key={ev.id} type="button" onClick={() => !ev.masked && openEvent(ev.id)} className={cx('rounded-full bg-surface-2 px-3 py-1 text-[12px] text-ink-2', ev.masked && 'italic text-ink-3')}>
                    {t('today.allDay')} · {ev.title}
                  </button>
                ))}
              </div>
            )}
            <div className="relative select-none" style={{ height }}>
              {slots.map((s, i) => {
                const isHour = s.endsWith(':00')
                return (
                  <div key={s} className="absolute left-0 right-0" style={{ top: i * px, height: px }}>
                    {isHour && (
                      <span className="tnum absolute -top-2 left-0 text-[11px] text-ink-3" style={{ width: LABEL_W - 8 }}>
                        {fmtTime(s, locale)}
                      </span>
                    )}
                    <div className="absolute inset-y-0 right-0" style={{ left: LABEL_W }}>
                      <Droppable id={`slot:${s}`} label={fmtTime(s, locale)} className={cx('h-full border-t', isHour ? 'border-line' : 'border-line/50')} overClassName="bg-accent-soft/60" />
                    </div>
                  </div>
                )
              })}
              {/* Slot droppables cover full width; content lanes sit on top with pointer-events on blocks only */}
              <div className="pointer-events-none absolute inset-y-0 right-0" style={{ left: LABEL_W }}>
                {lanes.meetings.map(({ item: { ev, start, end }, left, width }) => (
                  <EventBlock key={ev.id} event={ev} top={y(ev.start)} h={((end - start) / SLOT) * px} left={left} width={width} room={width * room} />
                ))}
                {lanes.tasks.map(({ item: { x, start, end }, left, width }) => (
                  <Swipeable key={x.id} disabled={isTicked(x)} right={{ label: laterLabel, run: () => postpone(x.id) }} left={{ label: t('swipe.unplan'), run: () => unplan(x.id) }} className="pointer-events-auto absolute rounded-md" style={{ top: y(x.plannedStart!), height: ((end - start) / SLOT) * px, ...shareStyle(left, width) }}>
                    <Draggable id={`task:${x.id}`} label={x.title} className="h-full" onClick={() => openTask(x.id)}>
                      <TaskBlock task={x} h={((end - start) / SLOT) * px} room={width * room} />
                    </Draggable>
                  </Swipeable>
                ))}
                {date === today && hhmmToMinutes(now) >= gridStart && hhmmToMinutes(now) <= gridEnd && (
                  <div className="absolute left-0 right-0 flex items-center" style={{ top: y(now) }}>
                    <span className="-ml-1 h-1.5 w-1.5 rounded-full bg-rose" />
                    <span className="h-px flex-1 bg-rose/60" />
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Plan & candidates */}
          <aside className={cx('min-h-0 flex-col gap-8 pb-4 md:flex md:overflow-y-auto md:pr-1', phoneView === 'plan' ? 'flex' : 'hidden')}>
            <Leftovers tasks={leftovers} today={today} />

            <DayBlocks blocks={blocksOn(blocks, date)} cap={cap} dayCapacityHours={settings.dayCapacityHours} />

            <div>
              <SectionLabel>{t('today.plan')}</SectionLabel>
              <Droppable id="untimed" label={t('today.plan')} className="min-h-[56px] rounded-xl transition-colors" overClassName="bg-accent-soft/60">
                {untimed.length === 0 && timed.length === 0 ? (
                  <p className="px-1 py-2 text-[13px] text-ink-3">{t('today.emptyPlan')}</p>
                ) : untimed.length === 0 ? (
                  <p className="px-1 py-2 text-[12px] text-ink-3">{t('today.dropHere')}</p>
                ) : (
                  <ul className="flex flex-col">
                    {untimed.map((x) => (
                      <li key={x.id}>
                        <Swipeable disabled={isTicked(x)} right={{ label: laterLabel, run: () => postpone(x.id) }} left={{ label: t('swipe.unplan'), run: () => unplan(x.id) }} className="relative rounded-lg">
                          <Draggable id={`task:${x.id}`} label={x.title} className="rounded-lg" onClick={() => openTask(x.id)}>
                            <PlanRow task={x} />
                          </Draggable>
                        </Swipeable>
                      </li>
                    ))}
                  </ul>
                )}
              </Droppable>
              <QuickAdd date={date} isToday={date === today} />
            </div>

            {/* dropping a planned task here takes it off the day */}
            <Droppable id="unplan" label={t('today.candidates')} className="-mx-2 rounded-xl px-2 transition-colors" overClassName="bg-surface-2">
              <SectionLabel>
                <button type="button" onClick={() => setCandidatesFolded(candidatesFolded ? '' : '1')} aria-expanded={!candidatesFolded} className="hit flex items-center gap-1 uppercase hover:text-ink">
                  {t('today.candidates')}
                  <span className="text-[11px]">{candidatesFolded ? '▸' : '▾'}</span>
                </button>
              </SectionLabel>
              <div className={cx('flex flex-col gap-4', candidatesFolded && 'hidden')}>
                <CandidateGroup label={t('today.overdue')} items={cands.overdue} tone="rose" date={date} />
                <CandidateGroup label={t('today.dueToday')} items={cands.due} tone="amber" date={date} />
                {cands.fromBlocks.length > 0 && (
                  <div>
                    <div className="mb-1 text-[12px] text-ink-3">{t('today.fromBlocks')}</div>
                    <ul className="flex flex-col gap-1">
                      {cands.fromBlocks.map(({ project, task }) =>
                        !task ? (
                          <li key={project.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px]" style={projectVars(project.color)}>
                            <span className="flex min-w-0 items-center gap-2 text-amber">
                              <ProjectDot color={project.color} />
                              <span className="truncate">{t('today.nextMissing', { project: project.name })}</span>
                            </span>
                            <Link to={`/projects/${project.id}`} className="shrink-0 text-[12px] text-ink-2 hover:text-ink">
                              {t('today.pick')} →
                            </Link>
                          </li>
                        ) : (
                          <CandidateRow key={task.id} task={task} date={date} />
                        ),
                      )}
                    </ul>
                  </div>
                )}
                <CandidateGroup label={t('today.chores')} items={cands.chores} date={date} />
                {cands.overdue.length + cands.due.length + cands.fromBlocks.length + cands.chores.length === 0 && (
                  <p className="text-[13px] text-ink-3">{t('today.noCandidates')}</p>
                )}
              </div>
            </Droppable>

            {missingNext.length > 0 && (
              <div>
                <SectionLabel>{t('review.noNextAction')}</SectionLabel>
                <ul className="flex flex-col gap-1">
                  {missingNext.map((p) => (
                    <NextActionPrompt key={p.id} projectId={p.id} tasks={tasks} />
                  ))}
                </ul>
              </div>
            )}

            <Journal kind="daily" date={date} label={t('today.notes')} placeholder={t('today.notesPlaceholder')} className="min-h-[96px]" />
          </aside>
        </div>
        <DragOverlay dropAnimation={null}>{activeTask ? <PlanRow task={activeTask} overlay /> : null}</DragOverlay>
      </div>
    </DndContext>
  )
}

/** Rollover: tasks planned for earlier days and not done – into today, back to the lists, or ticked off. */
function Leftovers({ tasks, today }: { tasks: ListedTask[]; today: ISODate }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projectMap = useProjectMap()
  const openTask = useUi((s) => s.openTask)
  const rescheduleTasks = useStore((s) => s.rescheduleTasks)
  if (tasks.length === 0) return null
  const ids = tasks.filter((x) => !isTicked(x)).map((x) => x.id)
  return (
    <div>
      <SectionLabel>{t('today.leftover')}</SectionLabel>
      <ul className="flex flex-col">
        {tasks.map((task) => {
          const project = task.projectId ? projectMap.get(task.projectId) : null
          // Leftovers are not repeated under Overdue / Due today, so they carry that deadline marker here.
          const overdue = !!task.dueDate && compareISO(task.dueDate, today) < 0
          const dueToday = task.dueDate === today
          return (
            <li key={task.id}>
              <Swipeable
                disabled={isTicked(task)}
                right={{ label: t('swipe.tomorrow'), run: () => rescheduleTasks([task.id], addDaysISO(today, 1)) }}
                left={{ label: t('swipe.unplan'), run: () => rescheduleTasks([task.id], undefined) }}
                className="relative rounded-lg"
              >
                <div className="touch-row flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-surface-2">
                  <TickBox task={task} className="shrink-0" />
                  <button type="button" onClick={() => openTask(task.id)} className="hit flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-left text-[13px]">
                    {/* date and deadline take a second line before the title gets too short */}
                    <span className="flex min-w-0 flex-[1_1_5rem] items-center gap-2">
                      <ProjectDot color={project?.color ?? null} size={6} />
                      <PriorityBar task={task} inline />
                      <span className={cx('truncate', isTicked(task) && 'strike', priorityTone(task))}>{task.title}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="tnum shrink-0 text-[11px] text-ink-3">{fmtDate(task.plannedDate!, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                      {(overdue || dueToday) && (
                        <Chip tone={overdue ? 'rose' : 'amber'} className="shrink-0">
                          {overdue ? t('task.overdue') : t('task.dueToday')}
                        </Chip>
                      )}
                    </span>
                  </button>
                  <IconButton label={t('today.toToday')} disabled={isTicked(task)} onClick={(e) => removeRow(e.currentTarget, () => rescheduleTasks([task.id], today))}>
                    <Plus size={14} />
                  </IconButton>
                  <IconButton label={t('today.unplan')} disabled={isTicked(task)} onClick={(e) => removeRow(e.currentTarget, () => rescheduleTasks([task.id], undefined))}>
                    <X size={14} />
                  </IconButton>
                </div>
              </Swipeable>
            </li>
          )
        })}
      </ul>
      {tasks.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-2 px-1">
          <Button size="sm" onClick={() => rescheduleTasks(ids, today)}>
            {t('today.allToToday')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => rescheduleTasks(ids, undefined)}>
            {t('today.allBack')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** The day's blocks from the week plan: which projects (or chores) the day is reserved for, and how much. */
function DayBlocks({ blocks, cap, dayCapacityHours }: { blocks: PlanBlock[]; cap: DayCapacity; dayCapacityHours: number }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projectMap = useProjectMap()
  const location = useLocation()
  if (blocks.length === 0 && !cap.isWorkDay) return null
  return (
    <div>
      <SectionLabel>{t('today.blocks')}</SectionLabel>
      {blocks.length === 0 ? (
        <p className="px-1 text-[13px] text-ink-3">
          {t('today.noBlocks')}{' '}
          <Link to="/week" className="whitespace-nowrap text-ink-2 hover:text-ink">
            {t('today.planWeek')} →
          </Link>
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {blocks.map((b) => {
            const project = b.projectId ? (projectMap.get(b.projectId) ?? null) : null
            const info = cap.blocks.find((x) => x.id === b.id)
            const minutes = info?.minutes ?? b.size * dayCapacityHours * 60
            const name = project ? project.name : t('week.chores')
            return (
              <li key={b.id} style={projectVars(project?.color ?? null)} className="pc-soft rounded-lg px-3 py-2">
                <div className="flex items-center gap-2 text-[13.5px] text-ink">
                  <ProjectDot color={project?.color ?? null} size={7} />
                  {project ? (
                    <Link to={`/projects/${project.id}`} className="touch-row min-w-0 flex-1 content-center truncate hover:underline">
                      {name}
                    </Link>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                  )}
                  <span className="tnum shrink-0 text-[12px] text-ink-2">
                    {BLOCK_SIZE_LABEL[b.size]} · {fmtHours(minutes, locale)}
                  </span>
                  {project && (
                    <Link to={`/focus/${project.id}`} state={{ from: location.pathname + location.search }} title={t('focus.startTitle')} aria-label={t('focus.start')} className="touch-size pc-text -mr-1 inline-flex shrink-0 items-center justify-center rounded p-0.5 opacity-70 hover:opacity-100">
                      <Target size={14} />
                    </Link>
                  )}
                </div>
                {(b.note || (info && info.meetingMinutes > 0)) && (
                  <div className="mt-0.5 pl-[15px] text-[12px] leading-snug text-ink-3">
                    {[b.note, info && info.meetingMinutes > 0 ? t('week.blockIncludes', { hours: fmtHours(info.meetingMinutes, locale) }) : null].filter(Boolean).join(' · ')}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * How a block uses the room it has (px): the narrower, the more goes to the title. Small type and no time from
 * where a word hardly fits (the hours stand at the left of the timeline), and as many lines as the height holds.
 */
function titleRoom(h: number, room: number) {
  const narrow = room < 110
  const line = narrow ? 13 : 15.6
  const inside = h - (narrow ? 4 : 8)
  const showTime = !narrow && inside >= line + 16
  return { narrow, showTime, lines: Math.max(1, Math.floor((inside - (showTime ? 16 : 0)) / line)) }
}

function BlockTitle({ text, lines, narrow, className }: { text: string; lines: number; narrow: boolean; className?: string | false }) {
  return (
    <span
      data-title
      className={cx('min-w-0 hyphens-auto', narrow ? 'text-[11px] leading-[13px] tracking-[-0.01em]' : 'text-[12.5px] leading-[15.6px]', lines > 1 || narrow ? 'wrap-anywhere' : 'truncate', className)}
      style={lines > 1 ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' } : narrow ? { height: 13, overflow: 'hidden' } : undefined}
    >
      {text}
    </span>
  )
}

/** `room`: about how wide it is on the screen, in px. */
function EventBlock({ event, top, h, left, width, room }: { event: VisibleEvent; top: number; h: number; left: number; width: number; room: number }) {
  const { t } = useTranslation()
  const locale = useLocale()
  const projectMap = useProjectMap()
  const openEvent = useUi((s) => s.openEvent)
  const project = event.projectId && !event.masked ? projectMap.get(event.projectId) : null
  const { narrow, showTime, lines } = titleRoom(h - 2, room)
  // Icons, the "free" tag and the join button need room beside the title; the event dialog has what is left out.
  const extras = room >= 180
  // A meeting that has its column to itself keeps joining within reach, as an icon where it is narrow.
  const canJoin = (extras || (width > 0.35 && room >= 100)) && !event.masked && !!joinUrlOf(event)
  return (
    <div
      style={{ top, height: h - 2, ...shareStyle(left, width), ...projectVars(project?.color ?? null) }}
      className={cx(
        'pointer-events-auto absolute overflow-hidden rounded-md border-l-2',
        isBlocking(event) ? 'bg-surface-2' : 'quiet border-dashed bg-transparent',
        project ? 'pc-line' : 'border-ink-3/60',
      )}
    >
      <button type="button" onClick={() => !event.masked && openEvent(event.id)} className={cx('h-full w-full text-left', narrow ? 'px-1 py-0.5' : 'px-2 py-1', canJoin && (extras ? 'pr-8 pointer-coarse:pr-10 md:pr-[90px]' : 'pr-8 pointer-coarse:pr-10'))} title={`${fmtTime(event.start, locale)}–${fmtTime(event.end, locale)} ${event.title}`}>
        <div className={cx('flex gap-1 overflow-hidden text-ink', lines > 1 ? 'items-start' : 'items-center')}>
          {extras &&
            (event.kind === 'online' ? (
              // on phones the Join icon already says "online": its room goes to the title
              <Video size={11} className={cx('shrink-0 text-ink-3', lines > 1 && 'mt-[2px]', canJoin && 'hidden md:block')} />
            ) : (
              <MapPin size={11} className={cx('shrink-0 text-ink-3', lines > 1 && 'mt-[2px]')} />
            ))}
          <BlockTitle text={event.title} lines={lines} narrow={narrow} className={event.masked && 'italic text-ink-3'} />
          {extras && event.private && <Lock size={10} className={cx('ml-1 shrink-0 text-ink-3', lines > 1 && 'mt-[2px]')} />}
          {extras && !isBlocking(event) && <span className="ml-1 shrink-0 text-[10px] uppercase tracking-wide text-ink-3">{t('event.freeTag')}</span>}
        </div>
        {showTime && (
          <div className="tnum mt-0.5 truncate text-[11px] leading-tight text-ink-3">
            {fmtTime(event.start, locale)}–{fmtTime(event.end, locale)}
          </div>
        )}
      </button>
      {/* vertically centred like the block's text */}
      {canJoin && <JoinLink event={event} iconOnPhone className={cx('absolute right-1 top-1/2 pointer-coarse:right-2.5 -translate-y-1/2', !extras && 'md:h-6! md:w-6! md:px-0! [&_span]:hidden!')} />}
    </div>
  )
}

function TaskBlock({ task, h, room }: { task: ListedTask; h: number; room: number }) {
  const locale = useLocale()
  const projectMap = useProjectMap()
  const project = task.projectId ? projectMap.get(task.projectId) : null
  const end = addMinutes(task.plannedStart!, task.estimateMinutes ?? 30)
  // the box to tick off takes its share of a narrow block; below that the title goes first and the drawer has the box
  const boxed = room >= 72
  const { narrow, showTime, lines } = titleRoom(h, boxed ? room - 26 : room)
  return (
    <div
      style={projectVars(project?.color ?? null)}
      title={task.title}
      className={cx('flex h-full items-start overflow-hidden rounded-md border-l-2', narrow ? 'gap-1 px-1 py-0.5' : 'gap-2 px-2 py-1', isTicked(task) ? 'border-line-2 bg-surface-2/60' : 'pc-line bg-accent-soft/70')}
    >
      {boxed && <TickBox task={task} className={cx(narrow ? 'scale-[0.8]' : 'mt-[2px] scale-90', 'pointer-coarse:scale-100', h < 60 && 'pointer-coarse:mt-0 pointer-coarse:self-center')} />}
      <div className="min-w-0">
        <div className={cx('flex gap-1.5', lines > 1 ? 'items-start' : 'items-center')}>
          {!narrow && <PriorityBar task={task} inline className={lines > 1 && 'mt-[6px]'} />}
          <BlockTitle text={task.title} lines={lines} narrow={narrow} className={cx(isTicked(task) && 'strike', priorityTone(task))} />
        </div>
        {showTime && (
          <div className="tnum mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight text-ink-3">
            <span className="whitespace-nowrap">
              {fmtTime(task.plannedStart!, locale)}–{fmtTime(end, locale)}
            </span>
            {project && (
              <>
                <ProjectDot color={project.color} size={5} /> <span className="truncate">{project.name}</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function PlanRow({ task, overlay }: { task: ListedTask; overlay?: boolean }) {
  return (
    <div className={cx('touch-row touch-row-top flex items-start gap-3 rounded-lg px-2 py-2', overlay ? 'card w-[320px] shadow-[var(--shadow)]' : 'hover:bg-surface-2')}>
      <TickBox task={task} className="mt-[3px]" />
      <div className="min-w-0 flex-1">
        <PriorityBar task={task} />
        <div className={cx('text-[14px] leading-snug wrap-anywhere', isTicked(task) && 'strike', priorityTone(task))}>{task.title}</div>
        <TaskMeta task={task} hidePlanned className="mt-1" />
      </div>
    </div>
  )
}

/** Direct entry: type a task, Enter puts it on the day's plan as a chore (no project). Everything else can follow in the drawer. */
function QuickAdd({ date, isToday }: { date: ISODate; isToday: boolean }) {
  const { t } = useTranslation()
  const addTask = useStore((s) => s.addTask)
  const [value, setValue] = useState('')
  const label = isToday ? t('today.quickAdd') : t('today.quickAddDay')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        // the day it is now, not the one it was when the field was drawn
        if (value.trim()) addTask({ title: value, projectId: null, status: 'next', plannedDate: isToday ? todayISO() : date })
        setValue('')
      }}
      className="flex items-center gap-3 px-2"
    >
      {/* as wide as a row's checkbox, so the text lines up with the titles above */}
      <span className="flex w-[18px] shrink-0 justify-center text-ink-3">
        <Plus size={14} />
      </span>
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={label} aria-label={label} className="w-full min-w-0 bg-transparent py-2 text-[14px] placeholder:text-ink-3 focus:outline-none" />
    </form>
  )
}

function CandidateGroup({ label, items, tone, date }: { label: string; items: Task[]; tone?: 'rose' | 'amber'; date: ISODate }) {
  if (items.length === 0) return null
  return (
    <div>
      <div className={cx('mb-1 text-[12px]', tone === 'rose' ? 'text-rose' : tone === 'amber' ? 'text-amber' : 'text-ink-3')}>{label}</div>
      <ul className="flex flex-col gap-1">
        {items.map((x) => (
          <CandidateRow key={x.id} task={x} date={date} />
        ))}
      </ul>
    </div>
  )
}

function CandidateRow({ task, date }: { task: Task; date: ISODate }) {
  const { t } = useTranslation()
  const projectMap = useProjectMap()
  const openTask = useUi((s) => s.openTask)
  const scheduleTask = useStore((s) => s.scheduleTask)
  const project = task.projectId ? projectMap.get(task.projectId) : null
  return (
    <li className="touch-row group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2">
      <button type="button" onClick={() => openTask(task.id)} className="hit flex min-w-0 flex-1 items-center gap-2 text-left text-[13px]">
        <ProjectDot color={project?.color ?? null} size={6} />
        <PriorityBar task={task} inline />
        <span className={cx('truncate', priorityTone(task))}>{task.title}</span>
        {task.status === 'next' && project && <span className="text-[10px] uppercase tracking-wide text-accent">{t('today.nextAction')}</span>}
      </button>
      <IconButton label={t('today.addToDay')} onClick={() => scheduleTask(task.id, date)} className="reveal opacity-0 group-hover:opacity-100">
        <Plus size={14} />
      </IconButton>
    </li>
  )
}

function NextActionPrompt({ projectId, tasks }: { projectId: string; tasks: Task[] }) {
  const { t } = useTranslation()
  const projectMap = useProjectMap()
  const setTaskStatus = useStore((s) => s.setTaskStatus)
  const addTask = useStore((s) => s.addTask)
  const [value, setValue] = useState('')
  const project = projectMap.get(projectId)
  if (!project) return null
  const candidates = tasks.filter((x) => x.projectId === projectId && isOpen(x) && x.status !== 'someday').sort(sortTasks)
  return (
    <li className="rounded-xl border border-dashed border-amber/50 px-3 py-2" style={projectVars(project.color)}>
      <div className="flex items-center gap-2 text-[13px]">
        <ProjectDot color={project.color} />
        <span className="truncate font-medium">{project.name}</span>
      </div>
      <ul className="mt-1 flex flex-col">
        {candidates.slice(0, 3).map((x) => (
          <li key={x.id} className="touch-row flex items-center justify-between gap-2 py-0.5 text-[12.5px] text-ink-2">
            <span className="truncate">{x.title}</span>
            <button type="button" onClick={() => setTaskStatus(x.id, 'next')} className="hit shrink-0 text-[12px] text-accent hover:underline">
              {t('today.pick')}
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) addTask({ title: value, projectId, status: 'next' })
          setValue('')
        }}
      >
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={t('today.addNext')} className="mt-1 w-full bg-transparent py-1 text-[12.5px] placeholder:text-ink-3 focus:outline-none" />
      </form>
    </li>
  )
}
