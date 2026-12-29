import type { BlockSize, CalendarEvent, EventKind, HHMM, ISODate, PlanBlock, Project, Settings, Task } from './types.ts'
import { DEFAULT_SETTINGS } from './types.ts'
import { compareISO, daysBetween, durationMinutes, hhmmToMinutes, isHHMM, isoWeekday, toISODate } from './dates.ts'

/** Settings with any malformed time replaced by its default, so capacity never turns into NaN. */
export function safeTimes(settings: Settings): Settings {
  const pick = (v: unknown, d: string) => (isHHMM(v) ? v : d)
  return {
    ...settings,
    workdayStart: pick(settings.workdayStart, DEFAULT_SETTINGS.workdayStart),
    workdayEnd: pick(settings.workdayEnd, DEFAULT_SETTINGS.workdayEnd),
    budgetStart: pick(settings.budgetStart, DEFAULT_SETTINGS.budgetStart),
    budgetEnd: pick(settings.budgetEnd, DEFAULT_SETTINGS.budgetEnd),
    dayCapacityHours: Number.isFinite(settings.dayCapacityHours) && settings.dayCapacityHours > 0 ? settings.dayCapacityHours : DEFAULT_SETTINGS.dayCapacityHours,
  }
}

export const isOpen = (t: Task) => t.status !== 'done'

/** Events shown as "free" (reminders, other people's holidays) never block time. */
export const isBlocking = (e: CalendarEvent) => (e.availability ?? 'busy') !== 'free'

/** A workshop of this length (or longer) costs the whole day; shorter workshops cost at least half a day. */
export const WORKSHOP_FULL_DAY_MINUTES = 5 * 60

export function nextActionOf(tasks: Task[], projectId: string): Task | undefined {
  return tasks.find((t) => t.projectId === projectId && t.status === 'next')
}

export function tasksOfProject(tasks: Task[], projectId: string | null): Task[] {
  return tasks.filter((t) => t.projectId === projectId)
}

export function openTasksOfProject(tasks: Task[], projectId: string): Task[] {
  return tasks.filter((t) => t.projectId === projectId && isOpen(t))
}

export function activeProjects(projects: Project[]): Project[] {
  return projects.filter((p) => p.status === 'active')
}

/** Projects that may receive and manage actions (dropdowns, board, today). */
export const isWorkable = (p: Project) => p.status === 'active' || p.status === 'planned'
/** Projects that can be edited at all (everything but archived). */
export const isManageable = (p: Project) => p.status !== 'archived'
export function workableProjects(projects: Project[]): Project[] {
  return projects.filter(isWorkable)
}

/** The sections projects are listed and ordered in: active, planned, the rest (someday and archived). */
export const projectGroup = (p: Project): 0 | 1 | 2 => (p.status === 'active' ? 0 : p.status === 'planned' ? 1 : 2)

/**
 * The user's project order, used wherever projects are listed: by section, then the dragged order
 * (projects never dragged come after), then due date, then name.
 */
export function compareProjects(a: Project, b: Project): number {
  const group = projectGroup(a) - projectGroup(b)
  if (group) return group
  if (a.order !== undefined || b.order !== undefined) {
    if (a.order === undefined) return 1
    if (b.order === undefined) return -1
    if (a.order !== b.order) return a.order - b.order
  }
  if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return compareISO(a.dueDate, b.dueDate)
  if (a.dueDate && !b.dueDate) return -1
  if (b.dueDate && !a.dueDate) return 1
  return a.name.localeCompare(b.name)
}

/** Active projects that violate the "exactly one next action" rule. */
export function projectsWithoutNextAction(projects: Project[], tasks: Task[]): Project[] {
  return activeProjects(projects).filter((p) => !nextActionOf(tasks, p.id))
}

export function tasksPlannedOn(tasks: Task[], date: ISODate): Task[] {
  return tasks.filter((t) => t.plannedDate === date)
}

/**
 * Rollover: open tasks that were planned for an earlier day and not done (someday ones excluded),
 * by priority, then oldest plan first. Today offers them again; nothing moves without the user's decision.
 */
export function leftoverTasks(tasks: Task[], today: ISODate): Task[] {
  return tasks
    .filter((t) => isOpen(t) && t.status !== 'someday' && !!t.plannedDate && compareISO(t.plannedDate, today) < 0)
    .sort((a, b) => byPriority(a, b) || compareISO(a.plannedDate!, b.plannedDate!) || sortTasks(a, b))
}

export function tasksDueOn(tasks: Task[], date: ISODate): Task[] {
  return tasks.filter((t) => t.dueDate === date)
}

export function overdueTasks(tasks: Task[], today: ISODate): Task[] {
  return tasks.filter((t) => isOpen(t) && t.dueDate && compareISO(t.dueDate, today) < 0)
}

export function eventsOn<E extends CalendarEvent>(events: E[], date: ISODate): E[] {
  return events
    .filter((e) => e.date === date)
    .sort((a, b) => (a.allDay ? -1 : b.allDay ? 1 : hhmmToMinutes(a.start) - hhmmToMinutes(b.start)))
}

/** Meetings still ahead (today's only until they end), in time order; `projectId` null = meetings without a project (PRJ-10, PRJ-11). */
export function upcomingMeetings<E extends CalendarEvent>(events: E[], projectId: string | null, today: ISODate, now: HHMM): E[] {
  return events
    .filter((e) => (e.projectId ?? null) === projectId && (e.date > today || (e.date === today && (e.allDay || e.end > now))))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.allDay ? -1 : b.allDay ? 1 : a.start.localeCompare(b.start)))
}

export function blocksOn(blocks: PlanBlock[], date: ISODate): PlanBlock[] {
  return blocks.filter((b) => b.date === date)
}

/**
 * Blocks in the plan: those of archived projects are history and left out. With hidePrivate also those of private
 * projects: that is the list to show. What a day still has room for is always worked out without it (dayCapacity in
 * Week, the TRMNL display, the agent's tools and the AI proposal): the time is taken, shown or not.
 */
export function visibleBlocks(blocks: PlanBlock[], projects: Project[], hidePrivate: boolean): PlanBlock[] {
  const hidden = new Set(projects.filter((p) => p.status === 'archived' || (hidePrivate && p.private)).map((p) => p.id))
  return blocks.filter((b) => !b.projectId || !hidden.has(b.projectId))
}

export function blockHours(size: BlockSize, settings: Settings): number {
  return size * settings.dayCapacityHours
}

export interface DayCapacity {
  workMinutes: number
  /** all blocking meetings of the day, clipped to the budget window */
  meetingMinutes: number
  /** meeting cost per project (null = no project), workshop minimum included; sums to meetingMinutes unless fullDay */
  meetingsByProject: { projectId: string | null; minutes: number }[]
  /** meetings not covered by a plan block (no project, or the project has no block that day) */
  uncoveredMeetingMinutes: number
  /** effective block time: per project the larger of the block and that project's meetings */
  blockMinutes: number
  /** meeting minutes that sit inside blocks */
  absorbedMinutes: number
  plannedTaskMinutes: number
  /** not blocked out yet ("unplanned"): work minus uncovered meetings minus effective blocks (0 when overplanned) */
  freeMinutes: number
  isWorkDay: boolean
  /** the whole day is taken: all-day busy event or a full-day workshop */
  fullDay: boolean
  /** per block: effective minutes and the meeting minutes it absorbs */
  blocks: { id: string; projectId: string | null; minutes: number; meetingMinutes: number }[]
}

/** A masked private meeting (visibility.ts) shows neither its kind nor its project; `cost` keeps both for the capacity. */
export type CapacityEvent = CalendarEvent & { cost?: { kind: EventKind; projectId: string | null } }
export const costOf = (e: CapacityEvent) => e.cost ?? { kind: e.kind, projectId: e.projectId ?? null }
/**
 * Meeting minutes per project (null = no project), each event clipped to the budget window. Minutes two
 * meetings share count once, for the one that starts first (the longer one, if both start together).
 * With `from` (minutes of the day) only what lies after it counts; what a short workshop takes beyond its
 * own time, up to half a day (`topUp`, included), runs off in the time without meetings after it, so none appears when it ends.
 */
function meetingCost(date: ISODate, settings: Settings, dayLength: number, events: CapacityEvent[], from = 0): { byProject: Map<string | null, number>; fullDay: boolean; topUp: number } {
  let fullDay = false
  const windowStart = hhmmToMinutes(settings.budgetStart)
  const windowEnd = hhmmToMinutes(settings.budgetEnd)
  const byProject = new Map<string | null, number>()
  let covered = from // end of the latest meeting so far; they come in the order they start
  const byStart = (a: CalendarEvent, b: CalendarEvent) => hhmmToMinutes(a.start) - hhmmToMinutes(b.start) || hhmmToMinutes(b.end) - hhmmToMinutes(a.end)
  const dayEvents = eventsOn(events, date).filter(isBlocking).sort(byStart)
  if (dayEvents.some((e) => e.allDay)) fullDay = true
  // Only the overlap with the budget window counts: evening and early-morning events are free of charge.
  const timed = dayEvents
    .filter((e) => !e.allDay)
    .map((e) => ({ e, start: Math.max(hhmmToMinutes(e.start), windowStart), end: Math.min(hhmmToMinutes(e.end), windowEnd) }))
    .filter((x) => x.end > x.start)
  /** Minutes between `a` and `from` without any meeting. */
  const idleSince = (a: number) => {
    let idle = 0
    let at = a
    for (const x of timed) {
      if (x.start >= from) break
      idle += Math.max(0, x.start - at)
      at = Math.max(at, x.end)
    }
    return idle + Math.max(0, from - at)
  }
  let ranOff = 0
  let topUp = 0
  for (const { e, start, end } of timed) {
    const dur = end - start
    const { kind, projectId: key } = costOf(e)
    let cost = Math.max(0, end - Math.max(start, covered))
    covered = Math.max(covered, end)
    if (kind === 'workshop') {
      if (dur >= WORKSHOP_FULL_DAY_MINUTES) fullDay = true
      const extra = Math.max(0, dayLength / 2 - dur)
      const gone = Math.min(extra, Math.max(0, idleSince(end) - ranOff))
      ranOff += gone
      topUp += extra - gone
      cost += extra - gone
    }
    if (cost === 0) continue
    byProject.set(key, (byProject.get(key) ?? 0) + cost)
  }
  return { byProject, fullDay, topUp }
}

const sum = (minutes: Iterable<number>) => [...minutes].reduce((a, b) => a + b, 0)

/** Estimated minutes of the open tasks planned for a day. */
const plannedMinutes = (tasks: Task[], date: ISODate) => sum(tasksPlannedOn(tasks, date).filter(isOpen).map((t) => t.estimateMinutes ?? 30))

export interface DayLoad {
  meetings: number
  planned: number
  /** what neither meetings nor planned tasks need */
  free: number
  /** what they need beyond the working time */
  over: number
}

/**
 * The capacity line of Today, the TRMNL display and the agent's plan_day: meetings, open planned tasks and
 * what they leave of the working time. Today counts from now on, any other day as a whole. The week plan's
 * blocks do not count here; Week and dayCapacity show what is not blocked out yet.
 * What a short workshop takes beyond its own time fills at most the working time the meetings leave, and is
 * never the reason for "too much": there is nothing to be done in it.
 */
export function dayLoad(date: ISODate, clock: { today: ISODate; now: HHMM }, rawSettings: Settings, events: CapacityEvent[], tasks: Task[]): DayLoad {
  const settings = safeTimes(rawSettings)
  const from = date === clock.today ? hhmmToMinutes(clock.now) : 0
  const isWorkDay = settings.workDays.includes(isoWeekday(date))
  const [start, end] = [hhmmToMinutes(settings.workdayStart), hhmmToMinutes(settings.workdayEnd)]
  const left = isWorkDay ? Math.max(0, end - Math.max(start, from)) : 0
  const { byProject, fullDay, topUp } = meetingCost(date, settings, isWorkDay ? end - start : settings.dayCapacityHours * 60, events, from)
  const held = sum(byProject.values()) - topUp
  const busy = fullDay ? Math.max(held, left) : held
  const meetings = busy + Math.min(topUp, Math.max(0, left - busy))
  const planned = plannedMinutes(tasks, date)
  return { meetings, planned, free: Math.max(0, left - meetings - planned), over: isWorkDay ? Math.max(0, busy + planned - left) : 0 }
}

export function dayCapacity(
  date: ISODate,
  rawSettings: Settings,
  events: CapacityEvent[],
  blocks: PlanBlock[],
  tasks: Task[],
): DayCapacity {
  const settings = safeTimes(rawSettings)
  const isWorkDay = settings.workDays.includes(isoWeekday(date))
  const workMinutes = isWorkDay ? durationMinutes(settings.workdayStart, settings.workdayEnd) : 0
  const dayLength = workMinutes || settings.dayCapacityHours * 60
  const { byProject, fullDay } = meetingCost(date, settings, dayLength, events)
  const meetingMinutesRaw = sum(byProject.values())
  const meetingMinutes = fullDay ? Math.max(meetingMinutesRaw, dayLength) : meetingMinutesRaw

  // A block for project X already contains X's meetings that day: the block costs max(block, meetings of X).
  const dayBlocks = blocksOn(blocks, date)
  const blockByProject = new Map<string | null, number>()
  for (const b of dayBlocks) blockByProject.set(b.projectId, (blockByProject.get(b.projectId) ?? 0) + blockHours(b.size, settings) * 60)
  const blockInfos = dayBlocks.map((b) => {
    const own = blockHours(b.size, settings) * 60
    const projectMeetings = b.projectId ? byProject.get(b.projectId) ?? 0 : 0
    const projectBlocks = blockByProject.get(b.projectId) ?? own
    // share this project's meetings across its blocks proportionally (usually there is just one)
    const share = (projectMeetings * own) / projectBlocks
    return { id: b.id, projectId: b.projectId, minutes: Math.max(own, share), meetingMinutes: Math.min(own, share) }
  })
  const blockMinutes = blockInfos.reduce((sum, b) => sum + b.minutes, 0)
  const absorbedMinutes = blockInfos.reduce((sum, b) => sum + b.meetingMinutes, 0)
  const coveredProjects = new Set(dayBlocks.map((b) => b.projectId).filter((p): p is string => !!p))
  const uncoveredRaw = [...byProject.entries()].filter(([pid]) => !pid || !coveredProjects.has(pid)).reduce((sum, [, m]) => sum + m, 0)
  const uncoveredMeetingMinutes = fullDay ? Math.max(uncoveredRaw, dayLength - blockMinutes) : uncoveredRaw

  const plannedTaskMinutes = plannedMinutes(tasks, date)
  const freeMinutes = Math.max(0, workMinutes - uncoveredMeetingMinutes - blockMinutes)
  const meetingsByProject = [...byProject].map(([projectId, minutes]) => ({ projectId, minutes }))
  return { workMinutes, meetingMinutes, meetingsByProject, uncoveredMeetingMinutes, blockMinutes, absorbedMinutes, plannedTaskMinutes, freeMinutes, isWorkDay, fullDay, blocks: blockInfos }
}

/** More meetings and blocks than working time: the Week row turns amber, and AI proposals never cause it. */
export const isOverplanned = (cap: DayCapacity) => cap.isWorkDay && cap.uncoveredMeetingMinutes + cap.blockMinutes > cap.workMinutes

/**
 * Candidates for today's plan, in a sensible order. Tasks in `exclude` (e.g. the leftovers shown above) are
 * left out of every group. `allTasks`: with the hidden private ones, so that a next action that is only hidden is
 * not called missing.
 */
export function candidatesForDay(
  date: ISODate,
  tasks: Task[],
  blocks: PlanBlock[],
  projects: Project[],
  exclude: ReadonlySet<string> = new Set(),
  allTasks: Task[] = tasks,
): { overdue: Task[]; due: Task[]; fromBlocks: { project: Project; task: Task | undefined }[]; chores: Task[] } {
  const open = tasks.filter((t) => isOpen(t) && t.plannedDate !== date && !exclude.has(t.id))
  const overdue = open.filter((t) => t.dueDate && compareISO(t.dueDate, date) < 0)
  const due = open.filter((t) => t.dueDate === date)
  const listed = new Set([...overdue, ...due].map((t) => t.id))
  // A task deliberately planned for a later day waits for that day; deadlines above are always shown.
  const waitsForLater = (t: Task) => !!t.plannedDate && compareISO(t.plannedDate, date) > 0
  // One entry per project, however many blocks it has today. A chore block has no project to suggest from;
  // its concrete candidates are the chores listed below.
  const fromBlocks = [...new Set(blocksOn(blocks, date).map((b) => b.projectId))]
    .map((projectId) => {
      const project = projects.find((p) => p.id === projectId)
      if (!project) return null
      const next = tasks.find((t) => t.projectId === project.id && t.status === 'next' && isOpen(t))
      // Already in today's plan, offered elsewhere or above, or waiting for its day → nothing to suggest for this block.
      if (next && (next.plannedDate === date || exclude.has(next.id) || listed.has(next.id) || waitsForLater(next))) return null
      if (!next && nextActionOf(allTasks, project.id)) return null
      return { project, task: next }
    })
    .filter((x): x is { project: Project; task: Task | undefined } => x !== null)
    // Missing next actions are hints, not tasks; keep them after the sorted suggestions.
    .sort((a, b) => a.task && b.task ? sortForDay(a.task, b.task) : Number(!a.task) - Number(!b.task))
  const chores = open.filter((t) => t.projectId === null && t.status === 'next' && !listed.has(t.id) && !waitsForLater(t))
  // Use the day's priority and default order within every candidate group.
  return { overdue: overdue.sort(sortForDay), due: due.sort(sortForDay), fromBlocks, chores: chores.sort(sortForDay) }
}

const STATUS_RANK = { next: 0, todo: 1, waiting: 2, someday: 3, done: 4 }

/** Default order everywhere: by status, then the user's manual order (board position). */
export function sortTasks(a: Task, b: Task): number {
  if (a.status !== b.status) return STATUS_RANK[a.status] - STATUS_RANK[b.status]
  return a.order - b.order
}

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 }

export function byPriority(a: Task, b: Task): number {
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
}

/** Order of a day's plan: what is done sinks to the end, the rest by priority, then the default order. */
export function sortForDay(a: Task, b: Task): number {
  const done = Number(a.status === 'done') - Number(b.status === 'done')
  return done || byPriority(a, b) || sortTasks(a, b)
}

export const URGENCY_HORIZON_DAYS = 14

/**
 * Urgency order, applied on request ("sort by urgency"):
 *  1. due within the horizon (overdue first), by due date, then priority
 *  2. no due date, by priority
 *  3. due later than the horizon, by due date, then priority
 * Ties keep the manual order.
 */
export function urgencyComparator(today: ISODate, horizonDays = URGENCY_HORIZON_DAYS): (a: Task, b: Task) => number {
  const tier = (t: Task) => (!t.dueDate ? 1 : daysBetween(today, t.dueDate) <= horizonDays ? 0 : 2)
  return (a, b) => {
    const ta = tier(a)
    const tb = tier(b)
    if (ta !== tb) return ta - tb
    if (ta !== 1 && a.dueDate !== b.dueDate) return compareISO(a.dueDate!, b.dueDate!)
    if (a.priority !== b.priority) return byPriority(a, b)
    return a.order - b.order
  }
}

export function sortByTime(a: { plannedStart?: string }, b: { plannedStart?: string }): number {
  if (!a.plannedStart) return 1
  if (!b.plannedStart) return -1
  return hhmmToMinutes(a.plannedStart) - hhmmToMinutes(b.plannedStart)
}

/** Weekly review: planned block hours vs. hours of completed tasks per project. */
export function plannedVsActual(
  weekDates: ISODate[],
  projects: Project[],
  tasks: Task[],
  blocks: PlanBlock[],
  settings: Settings,
): { project: Project | null; plannedMinutes: number; actualMinutes: number; doneCount: number }[] {
  const inWeek = (d?: ISODate) => !!d && weekDates.includes(d)
  const rows = new Map<string | null, { plannedMinutes: number; actualMinutes: number; doneCount: number }>()
  const bump = (key: string | null) => {
    if (!rows.has(key)) rows.set(key, { plannedMinutes: 0, actualMinutes: 0, doneCount: 0 })
    return rows.get(key)!
  }
  for (const b of blocks.filter((b) => inWeek(b.date))) bump(b.projectId).plannedMinutes += blockHours(b.size, settings) * 60
  for (const t of tasks.filter((t) => t.status === 'done' && t.completedAt && inWeek(toISODate(new Date(t.completedAt))))) {
    const r = bump(t.projectId)
    r.actualMinutes += t.estimateMinutes ?? 30
    r.doneCount += 1
  }
  return [...rows.entries()]
    .map(([key, v]) => ({ project: key ? projects.find((p) => p.id === key) ?? null : null, ...v }))
    .sort((a, b) => b.plannedMinutes + b.actualMinutes - (a.plannedMinutes + a.actualMinutes))
}
