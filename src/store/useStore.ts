import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type {
  BlockSize,
  CalendarEvent,
  InboxItem,
  ISODate,
  Locale,
  PlanBlock,
  Project,
  Review,
  Settings,
  Task,
  TaskStatus,
} from '@/domain/types'
import { DEFAULT_SETTINGS } from '@/domain/types'
import { buildSampleData } from '@/domain/sample'
import { todayISO } from '@/domain/dates'
import { completeWithRecurrence, nextColor, statusInProject, uncomplete, withSeries, withSingleNext } from '@/domain/taskRules'
import { STORE_VERSION, migratePersisted } from '@/domain/migrations'
import { mergeImportedEvents } from '@/domain/eventMerge'
import { reviewId } from '@/domain/snapshot'
import { storage } from '@/sync/storage'
import { type Deletion, deletionOf, goalDeletion, isStep, moveOf, restoreDeletion, tickOf } from '@/domain/undo'
import { privateProjectIds, withoutProject } from '@/domain/visibility'

export { STORE_VERSION, migratePersisted }
import { compareProjects, projectGroup, urgencyComparator } from '@/domain/selectors'

const now = () => new Date().toISOString()
const uid = () => crypto.randomUUID()

export interface DataSnapshot {
  version: number
  exportedAt: string
  inbox: InboxItem[]
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  blocks: PlanBlock[]
  reviews: Review[]
  settings: Settings
}

interface State {
  inbox: InboxItem[]
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  blocks: PlanBlock[]
  reviews: Review[]
  settings: Settings
  seeded: boolean
  /** What can be undone: the last deletion, tick or move in the plan; only in memory and until the next one. */
  lastDeletion: Deletion | null
  /** The deletion before it: a tick or a move must not take the way back to what was deleted. */
  deletionBefore: Deletion | null
  /** Brings the last deleted records back; everything changed since stays as it is. */
  undoDeletion: () => void
  forgetDeletion: () => void

  // inbox
  addInboxItem: (text: string) => InboxItem
  updateInboxItem: (id: string, text: string) => void
  removeInboxItem: (id: string) => void
  /** The item became something else (Clarify): it leaves the inbox, which is no deletion to undo. */
  fileInboxItem: (id: string) => void
  deferInboxItem: (id: string) => void

  // projects
  addProject: (input: Partial<Project> & { name: string }) => Project
  updateProject: (id: string, patch: Partial<Project>) => void
  deleteProject: (id: string) => void
  removeGoal: (projectId: string, goalId: string) => void
  /** Move a project within its section of the projects list: before the given project, or to the end (beforeId null). */
  reorderProject: (id: string, beforeId: string | null) => void

  // tasks
  addTask: (input: Partial<Task> & { title: string }) => Task
  updateTask: (id: string, patch: Partial<Task>) => void
  deleteTask: (id: string) => void
  setTaskStatus: (id: string, status: TaskStatus) => void
  /** Move a task into a column at a position: before the given task, or at the end (beforeId null). */
  reorderTask: (id: string, status: TaskStatus, beforeId: string | null) => void
  /** Re-apply the automatic urgency order (priority, due date) to one column. */
  sortColumnByUrgency: (status: TaskStatus) => void
  completeTask: (id: string, done?: boolean) => void
  addTaskNote: (id: string, text: string) => void
  scheduleTask: (id: string, date: ISODate | undefined, start?: string) => void
  /** Rollover: plan several tasks for a day (time of day dropped), or take them off the plan (date undefined). */
  rescheduleTasks: (ids: string[], date: ISODate | undefined) => void

  // events
  addEvent: (input: Omit<CalendarEvent, 'id' | 'source'> & { source?: CalendarEvent['source'] }) => CalendarEvent
  updateEvent: (id: string, patch: Partial<CalendarEvent>) => void
  deleteEvent: (id: string) => void
  /** Replaces the previous import of that source: its old events are dropped, the new ones added (kind/project overrides survive, and from a file so do meetings with notes). */
  importEvents: (events: CalendarEvent[], source: 'ics' | 'm365') => { total: number; kept: number; removed: number }
  /** Link every meeting of an Outlook series to a project (null: unlink); new occurrences follow on sync (CAL-10). */
  linkSeries: (seriesId: string, projectId: string | null) => void

  // plan blocks
  addBlock: (date: ISODate, projectId: string | null, size?: BlockSize, note?: string) => PlanBlock
  updateBlock: (id: string, patch: Partial<PlanBlock>) => void
  removeBlock: (id: string) => void

  // reviews
  saveReview: (kind: Review['kind'], date: ISODate, notes: string) => void

  // settings & data
  updateSettings: (patch: Partial<Settings>) => void
  loadSample: (locale: Locale) => void
  clearAll: () => void
  exportData: () => DataSnapshot
  importData: (snapshot: DataSnapshot) => void
}

/** True when the object looks like a Zendo export (arrays present, version numeric or missing). */
export function isDataSnapshot(x: unknown): x is DataSnapshot {
  if (!x || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  const arrays = ['inbox', 'projects', 'tasks', 'events', 'blocks']
  return arrays.every((k) => Array.isArray(o[k])) && (o.version === undefined || typeof o.version === 'number')
}

/** Makes a tick or a move undoable; what was deleted just before stays within reach behind it. */
const step = (s: State, next: Deletion | null): Partial<State> =>
  next ? { lastDeletion: next, deletionBefore: s.lastDeletion && !isStep(s.lastDeletion) ? s.lastDeletion : s.deletionBefore } : {}
const deleted = (next: Deletion | null): Partial<State> => (next ? { lastDeletion: next, deletionBefore: null } : {})
/** Unticked by hand: nothing left to undo about it. */
const unticked = (s: State, id: string): Partial<State> =>
  s.lastDeletion?.kind === 'done' && s.lastDeletion.was![0].id === id ? { lastDeletion: s.deletionBefore, deletionBefore: null } : {}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      inbox: [],
      projects: [],
      tasks: [],
      events: [],
      blocks: [],
      reviews: [],
      settings: DEFAULT_SETTINGS,
      seeded: false,

      lastDeletion: null,
      deletionBefore: null,
      undoDeletion: () =>
        set((s) => {
          if (!s.lastDeletion) return {}
          const { inbox, projects, tasks, events, blocks } = s
          return { ...restoreDeletion({ inbox, projects, tasks, events, blocks }, s.lastDeletion), lastDeletion: s.deletionBefore, deletionBefore: null }
        }),
      forgetDeletion: () => set({ lastDeletion: null, deletionBefore: null }),

      addInboxItem: (text) => {
        const item: InboxItem = { id: uid(), text: text.trim(), createdAt: now() }
        set((s) => ({ inbox: [...s.inbox, item] }))
        return item
      },
      updateInboxItem: (id, text) => set((s) => ({ inbox: s.inbox.map((i) => (i.id === id ? { ...i, text } : i)) })),
      removeInboxItem: (id) => set((s) => ({ ...deleted(deletionOf(s, 'inbox', id)), inbox: s.inbox.filter((i) => i.id !== id) })),
      fileInboxItem: (id) => set((s) => ({ inbox: s.inbox.filter((i) => i.id !== id) })),
      deferInboxItem: (id) =>
        set((s) => {
          const item = s.inbox.find((i) => i.id === id)
          if (!item) return {}
          return { inbox: [...s.inbox.filter((i) => i.id !== id), item] }
        }),

      addProject: (input) => {
        const project: Project = {
          id: uid(),
          status: 'active',
          color: nextColor(get().projects),
          createdAt: now(),
          updatedAt: now(),
          ...input,
          name: input.name.trim(),
        }
        set((s) => ({ projects: [...s.projects, project] }))
        return project
      },
      updateProject: (id, patch) =>
        set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...patch, updatedAt: now() } : p)) })),
      reorderProject: (id, beforeId) =>
        set((s) => {
          const target = s.projects.find((p) => p.id === id)
          if (!target) return {}
          // the whole section gets places, so projects never dragged keep where they were shown
          const section = s.projects.filter((p) => p.id !== id && projectGroup(p) === projectGroup(target)).sort(compareProjects)
          const at = beforeId ? section.findIndex((p) => p.id === beforeId) : -1
          section.splice(at >= 0 ? at : section.length, 0, target)
          const orders = new Map(section.map((p, i) => [p.id, (i + 1) * 1000]))
          return { projects: s.projects.map((p) => (orders.has(p.id) && orders.get(p.id) !== p.order ? { ...p, order: orders.get(p.id)!, updatedAt: now() } : p)) }
        }),
      deleteProject: (id) =>
        set((s) => ({
          ...deleted(deletionOf(s, 'project', id)),
          projects: s.projects.filter((p) => p.id !== id),
          tasks: s.tasks.filter((t) => t.projectId !== id),
          blocks: s.blocks.filter((b) => b.projectId !== id),
          events: s.events.map((e) => (e.projectId === id ? withoutProject(e, privateProjectIds(s.projects).has(id)) : e)),
        })),
      removeGoal: (projectId, goalId) =>
        set((s) => {
          const project = s.projects.find((p) => p.id === projectId)
          const gone = project && goalDeletion(project, goalId)
          if (!gone) return {}
          return { ...deleted(gone), projects: s.projects.map((p) => (p === project ? { ...p, goals: p.goals!.filter((g) => g.id !== goalId), updatedAt: now() } : p)) }
        }),

      addTask: (input) => {
        const task: Task = {
          id: uid(),
          projectId: null,
          status: 'todo',
          priority: 'normal',
          notes: [],
          order: Date.now(),
          createdAt: now(),
          updatedAt: now(),
          ...input,
          title: input.title.trim(),
        }
        set((s) => ({
          tasks: [...(task.status === 'next' ? withSingleNext(s.tasks, task.id, task.projectId) : s.tasks), task],
        }))
        return task
      },
      updateTask: (id, patch) =>
        set((s) => {
          const target = s.tasks.find((t) => t.id === id)
          if (!target) return {}
          const status = patch.status ?? (patch.projectId === undefined ? target.status : statusInProject(s.tasks, target, patch.projectId))
          let edited: Task = { ...target, ...patch, status, updatedAt: now() }
          // a patch that sets the rhythm itself ("from now on") is taken as it is
          if (!('regularDates' in patch)) edited = withSeries(target, edited)
          let tasks = s.tasks.map((t) => (t.id === id ? edited : t))
          const updated = tasks.find((t) => t.id === id)
          if (updated && updated.status === 'next') tasks = withSingleNext(tasks, id, updated.projectId)
          return { tasks }
        }),
      deleteTask: (id) => set((s) => ({ ...deleted(deletionOf(s, 'task', id)), tasks: s.tasks.filter((t) => t.id !== id) })),
      setTaskStatus: (id, status) =>
        set((s) => {
          const target = s.tasks.find((t) => t.id === id)
          if (!target) return {}
          if (status === 'done') return { ...step(s, tickOf(s, id)), tasks: completeWithRecurrence(s.tasks, target) }
          if (target.status === 'done') return { ...unticked(s, id), tasks: uncomplete(s.tasks, target, status) }
          let tasks = s.tasks.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status,
                  order: Date.now(),
                  updatedAt: now(),
                  completedAt: undefined,
                }
              : t,
          )
          if (status === 'next') tasks = withSingleNext(tasks, id, target.projectId)
          return { tasks }
        }),
      reorderTask: (id, status, beforeId) =>
        set((s) => {
          const target = s.tasks.find((t) => t.id === id)
          if (!target) return {}
          let tasks: Task[]
          if (status === 'done' && target.status !== 'done') tasks = completeWithRecurrence(s.tasks, target)
          // out of Done: a real undo, so the occurrence it spawned does not stay as a second copy
          else if (target.status === 'done' && status !== 'done') tasks = uncomplete(s.tasks, target, status)
          else tasks = s.tasks.map((t) => (t.id === id ? { ...t, status, updatedAt: now() } : t))
          if (status === 'next') tasks = withSingleNext(tasks, id, target.projectId)
          const moved = tasks.find((t) => t.id === id)!
          const column = tasks.filter((t) => t.status === status && t.id !== id).sort((a, b) => a.order - b.order)
          const at = beforeId ? column.findIndex((t) => t.id === beforeId) : -1
          column.splice(at >= 0 ? at : column.length, 0, moved)
          const orders = new Map(column.map((t, i) => [t.id, (i + 1) * 1000]))
          // only records whose place changed become new objects (and are sent)
          return { tasks: tasks.map((t) => (orders.has(t.id) && orders.get(t.id) !== t.order ? { ...t, order: orders.get(t.id)! } : t)) }
        }),
      sortColumnByUrgency: (status) =>
        set((s) => {
          const column = s.tasks.filter((t) => t.status === status).sort(urgencyComparator(todayISO()))
          const orders = new Map(column.map((t, i) => [t.id, (i + 1) * 1000]))
          return { tasks: s.tasks.map((t) => (orders.has(t.id) && orders.get(t.id) !== t.order ? { ...t, order: orders.get(t.id)!, updatedAt: now() } : t)) }
        }),
      completeTask: (id, done = true) =>
        set((s) => {
          const target = s.tasks.find((t) => t.id === id)
          if (!target) return {}
          if (done) return { ...step(s, tickOf(s, id)), tasks: completeWithRecurrence(s.tasks, target) }
          return { ...unticked(s, id), tasks: uncomplete(s.tasks, target) }
        }),
      addTaskNote: (id, text) =>
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id ? { ...t, notes: [...t.notes, { id: uid(), text: text.trim(), createdAt: now() }], updatedAt: now() } : t,
          ),
        })),
      scheduleTask: (id, date, start) =>
        set((s) => ({
          ...step(s, moveOf(s, [id], date, date ? start : undefined)),
          tasks: s.tasks.map((t) =>
            t.id === id ? withSeries(t, { ...t, plannedDate: date, plannedStart: date ? start : undefined, updatedAt: now() }) : t,
          ),
        })),
      rescheduleTasks: (ids, date) =>
        set((s) => {
          const set_ = new Set(ids)
          return { ...step(s, moveOf(s, ids, date)), tasks: s.tasks.map((t) => (set_.has(t.id) ? withSeries(t, { ...t, plannedDate: date, plannedStart: undefined, updatedAt: now() }) : t)) }
        }),

      addEvent: (input) => {
        const event: CalendarEvent = { id: uid(), source: 'manual', ...input }
        set((s) => ({ events: [...s.events, event] }))
        return event
      },
      updateEvent: (id, patch) => set((s) => ({ events: s.events.map((e) => (e.id === id ? { ...e, ...patch } : e)) })),
      deleteEvent: (id) => set((s) => ({ ...deleted(deletionOf(s, 'event', id)), events: s.events.filter((e) => e.id !== id) })),
      importEvents: (incoming, source) => {
        let result = { total: 0, kept: 0, removed: 0 }
        set((s) => {
          const { events, ...counts } = mergeImportedEvents(s.events.filter((e) => e.source === source), incoming.map((ev) => ({ ...ev, source })), { projects: s.projects, keepNotes: source === 'ics' })
          result = counts
          return { events: [...s.events.filter((e) => e.source !== source), ...events] }
        })
        return result
      },
      linkSeries: (seriesId, projectId) =>
        set((s) => ({
          projects: s.projects.map((p) => {
            const linked = p.meetingSeries?.includes(seriesId) ?? false
            if (linked === (p.id === projectId)) return p
            const meetingSeries = linked ? p.meetingSeries!.filter((x) => x !== seriesId) : [...(p.meetingSeries ?? []), seriesId]
            return { ...p, meetingSeries, updatedAt: now() }
          }),
          events: s.events.map((e) => (e.seriesId === seriesId ? { ...e, projectId } : e)),
        })),

      addBlock: (date, projectId, size = 0.5, note) => {
        const block: PlanBlock = { id: uid(), date, projectId, size, ...(note?.trim() ? { note: note.trim() } : {}) }
        set((s) => ({ blocks: [...s.blocks, block] }))
        return block
      },
      updateBlock: (id, patch) => set((s) => ({ blocks: s.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)) })),
      removeBlock: (id) => set((s) => ({ ...deleted(deletionOf(s, 'block', id)), blocks: s.blocks.filter((b) => b.id !== id) })),

      saveReview: (kind, date, notes) =>
        set((s) => {
          const existing = s.reviews.find((r) => r.kind === kind && r.date === date)
          if (existing) {
            return { reviews: s.reviews.map((r) => (r.id === existing.id ? { ...r, notes, updatedAt: now() } : r)) }
          }
          return { reviews: [...s.reviews, { id: reviewId(kind, date), kind, date, notes, updatedAt: now() }] }
        }),

      updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
      loadSample: (locale) => {
        const data = buildSampleData(locale)
        set((s) => ({ ...data, settings: { ...s.settings, locale }, seeded: true, lastDeletion: null }))
      },
      clearAll: () => set({ inbox: [], projects: [], tasks: [], events: [], blocks: [], reviews: [], seeded: true, lastDeletion: null }),
      exportData: () => {
        const s = get()
        return {
          version: STORE_VERSION,
          exportedAt: now(),
          inbox: s.inbox,
          projects: s.projects,
          tasks: s.tasks,
          events: s.events,
          blocks: s.blocks,
          reviews: s.reviews,
          settings: s.settings,
        }
      },
      importData: (raw) => {
        if (!isDataSnapshot(raw)) throw new Error('not_a_snapshot')
        const snap = migratePersisted({ ...raw } as DataSnapshot, raw.version ?? 1)
        set({
          inbox: snap.inbox ?? [],
          projects: snap.projects ?? [],
          tasks: snap.tasks ?? [],
          events: snap.events ?? [],
          blocks: snap.blocks ?? [],
          reviews: snap.reviews ?? [],
          settings: { ...DEFAULT_SETTINGS, ...(snap.settings ?? {}) },
          seeded: true,
          lastDeletion: null,
      deletionBefore: null,
        })
      },
    }),
    {
      name: 'zendo.v1',
      // A full or blocked storage must not make an action fail: the cache is then behind, the server is not.
      storage: createJSONStorage(() => ({ getItem: storage.get, setItem: (k, v) => void storage.setFirst(k, v), removeItem: storage.remove })),
      version: STORE_VERSION,
      migrate: (persisted, version) => migratePersisted(persisted as Partial<State>, version) as State,
      partialize: (s) => ({
        inbox: s.inbox,
        projects: s.projects,
        tasks: s.tasks,
        events: s.events,
        blocks: s.blocks,
        reviews: s.reviews,
        settings: s.settings,
        seeded: s.seeded,
      }),
    },
  ),
)
