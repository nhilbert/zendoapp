import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { PlanBlock, Project, Task } from '@/domain/types'
import { compareProjects, isWorkable, visibleBlocks } from '@/domain/selectors'
import { type VisibleEvent, asChores, isPrivate, pickableProjects, privateProjectIds, visibleEvents, visibleTasks } from '@/domain/visibility'
import { useStore } from './useStore'
import { type ListedTask, useTicked, withTicked } from './ticking'

/**
 * "Hide private" mode: pages read tasks/projects/blocks through these hooks so
 * private items (and everything belonging to a private project) disappear from
 * every list, board, plan and review at once. The rule is in domain/visibility.ts.
 * A private item opened on purpose keeps full access.
 */
export type { VisibleEvent }

export function useHidePrivate(): boolean {
  return useStore((s) => !!s.settings.hidePrivate)
}

/** Listed projects in the user's order: not archived (unless asked for) and not private while hiding. */
export function useVisibleProjects(opts: { includeArchived?: boolean } = {}): Project[] {
  const projects = useStore((s) => s.projects)
  const hide = useHidePrivate()
  const includeArchived = !!opts.includeArchived
  return useMemo(
    () => projects.filter((p) => (includeArchived || p.status !== 'archived') && (!hide || !p.private)).sort(compareProjects),
    [projects, hide, includeArchived],
  )
}

/**
 * Workable tasks: chores plus tasks of active/planned projects (includeInactive: of every project);
 * private ones removed while hiding.
 */
export function useVisibleTasks(opts: { includeInactive?: boolean } = {}): ListedTask[] {
  const tasks = useListedTasks()
  const projects = useStore((s) => s.projects)
  const hide = useHidePrivate()
  const includeInactive = !!opts.includeInactive
  return useMemo(() => {
    const listed = new Set(projects.filter((p) => includeInactive || isWorkable(p)).map((p) => p.id))
    return visibleTasks(asChores(tasks, projects), projects, hide).filter((t) => !t.projectId || listed.has(t.projectId))
  }, [tasks, projects, hide, includeInactive])
}

/** All actions, the hidden ones too, with those just ticked off in their old place: what a page says about them changes only when they go. */
export function useListedTasks(): ListedTask[] {
  const tasks = useStore((s) => s.tasks)
  const was = useTicked((s) => s.was)
  return useMemo(() => withTicked(tasks, was), [tasks, was])
}

export function useVisibleBlocks(): PlanBlock[] {
  const blocks = useStore((s) => s.blocks)
  const projects = useStore((s) => s.projects)
  const hide = useHidePrivate()
  return useMemo(() => visibleBlocks(blocks, projects, hide), [blocks, projects, hide])
}

/** The blocks that take time from a day, hidden private ones included: for dayCapacity only, not to be listed. */
export function useCountedBlocks(): PlanBlock[] {
  const blocks = useStore((s) => s.blocks)
  const projects = useStore((s) => s.projects)
  return useMemo(() => visibleBlocks(blocks, projects, false), [blocks, projects])
}

/**
 * Tasks for one project's own pages (project, focus). In a private project, opened on purpose, all of them;
 * in any other its private tasks are left out while hiding, and `hiddenNext` says that one of them is the next action.
 */
export function useProjectTasks(projectId: string | undefined): { tasks: ListedTask[]; hiddenNext: boolean } {
  const tasks = useListedTasks()
  const hide = useStore((s) => !!s.settings.hidePrivate && !s.projects.find((p) => p.id === projectId)?.private)
  return useMemo(() => {
    const mine = tasks.filter((t) => t.projectId === projectId)
    const shown = hide ? mine.filter((t) => !t.private) : mine
    return { tasks: shown, hiddenNext: mine.some((t) => t.status === 'next') && !shown.some((t) => t.status === 'next') }
  }, [tasks, projectId, hide])
}

/** Options for a project picker; a private project already set is named "Private project" while hiding. */
export function useProjectOptions(current: string | null | undefined): { id: string; name: string }[] {
  const projects = useStore((s) => s.projects)
  const hide = useHidePrivate()
  const { t } = useTranslation()
  return useMemo(() => pickableProjects(projects, current, hide).map(({ project, masked }) => ({ id: project.id, name: masked ? t('privacy.project') : project.name })), [projects, current, hide, t])
}

/** Whether a record is private and hidden now, and a project's name as it may be shown (sync's list of replaced changes). */
export function usePrivacy(): { isHidden: (collection: string, id: string, record?: unknown) => boolean; projectName: (id: string) => string | undefined } {
  const projects = useStore((s) => s.projects)
  const tasks = useStore((s) => s.tasks)
  const events = useStore((s) => s.events)
  const blocks = useStore((s) => s.blocks)
  const hide = useHidePrivate()
  const { t } = useTranslation()
  return useMemo(() => {
    const ids = privateProjectIds(projects)
    const lists: Record<string, { id: string; private?: boolean; projectId?: string | null }[]> = { projects, tasks, events, blocks }
    return {
      // `given`: the record itself where it need not be in the store (one the server refused)
      isHidden: (collection, id, given) => {
        const known = [lists[collection]?.find((r) => r.id === id), given as Task | undefined]
        return hide && collection !== 'settings' && known.some((r) => !!r && isPrivate(r, ids))
      },
      projectName: (id) => (hide && ids.has(id) ? t('privacy.project') : projects.find((p) => p.id === id)?.name),
    }
  }, [projects, tasks, events, blocks, hide, t])
}

/**
 * Events are never removed while hiding private items – their time is still
 * taken – but private ones are masked: generic title, no details, no project,
 * and they cannot be opened.
 */
export function useVisibleEvents(): VisibleEvent[] {
  const events = useStore((s) => s.events)
  const projects = useStore((s) => s.projects)
  const hide = useHidePrivate()
  const { t } = useTranslation()
  return useMemo(() => visibleEvents(events, projects, hide, t('privacy.privateEvent')), [events, projects, hide, t])
}
