import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ChevronDown, ChevronUp, Plus, Target, X } from 'lucide-react'
import type { ProjectStatus, Task } from '@/domain/types'
import { PROJECT_COLORS } from '@/domain/types'
import { addDaysISO, fmtDate, fmtWeekday, startOfWeekISO } from '@/domain/dates'
import { nextActionOf, sortTasks } from '@/domain/selectors'
import { useStore } from '@/store/useStore'
import { isTicked } from '@/store/ticking'
import { useProjectTasks } from '@/store/visible'
import { Button, Checkbox, DateInput, IconButton, Select, SectionLabel, Textarea, cx, removeRow } from '@/components/ui'
import { useUpLink } from '@/components/back'
import { useToday } from '@/components/useNow'
import { ProjectDot, TaskRow, projectVars, useLocale } from '@/components/TaskBits'
import { ProjectMeetings } from '@/components/ProjectMeetings'

export default function ProjectPage() {
  const { t } = useTranslation()
  const locale = useLocale()
  const navigate = useNavigate()
  const { id } = useParams()
  const project = useStore((s) => s.projects.find((p) => p.id === id))
  const { tasks, hiddenNext } = useProjectTasks(id)
  const today = useToday()
  const blocks = useStore((s) => s.blocks)
  const settings = useStore((s) => s.settings)
  const updateProject = useStore((s) => s.updateProject)
  const deleteProject = useStore((s) => s.deleteProject)
  const removeGoal = useStore((s) => s.removeGoal)
  const addTask = useStore((s) => s.addTask)
  const setTaskStatus = useStore((s) => s.setTaskStatus)
  const up = useUpLink('/projects')
  const [newTitle, setNewTitle] = useState('')
  const [newGoal, setNewGoal] = useState('')

  if (!project) {
    return (
      <div className="mx-auto max-w-3xl">
        <Link to="/projects" className="text-ink-2 hover:text-ink">
          ← {t('nav.projects')}
        </Link>
      </div>
    )
  }

  const archived = project.status === 'archived'
  const goals = project.goals ?? []
  const setGoals = (next: typeof goals) => updateProject(project.id, { goals: next })
  const moveGoal = (index: number, delta: number) => {
    const next = [...goals]
    const [g] = next.splice(index, 1)
    next.splice(index + delta, 0, g)
    setGoals(next)
  }
  // Names what goes, also what this page does not show (past blocks, private actions).
  const deleteQuestion = () => {
    const s = useStore.getState()
    const count = (items: { projectId?: string | null }[]) => items.filter((x) => x.projectId === project.id).length
    const [actions, planned, meetings] = [count(s.tasks), count(s.blocks), count(s.events)]
    return [
      t('project.deleteConfirm', { name: project.name }),
      [actions && t('project.deleteTasks', { count: actions }), planned && t('project.deleteBlocks', { count: planned }), meetings && t('project.deleteMeetings', { count: meetings })].filter(Boolean).join('\n'),
      archived ? '' : t('project.deleteArchive'),
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  const mine = [...tasks].sort(sortTasks)
  const next = nextActionOf(tasks, project.id)
  const todo = mine.filter((x) => x.status === 'todo')
  const waiting = mine.filter((x) => x.status === 'waiting')
  const someday = mine.filter((x) => x.status === 'someday')
  const done = mine.filter((x) => x.status === 'done')
  const horizonStart = startOfWeekISO(today)
  const horizonEnd = addDaysISO(horizonStart, 14)
  const myBlocks = blocks.filter((b) => b.projectId === project.id && b.date >= horizonStart && b.date < horizonEnd).sort((a, b) => a.date.localeCompare(b.date))

  const row = (task: Task, options?: { showMakeNext?: boolean }) => (
    <TaskRow key={task.id} task={task} onMakeNext={options?.showMakeNext && !archived ? () => setTaskStatus(task.id, 'next') : undefined} />
  )

  return (
    <div className="mx-auto max-w-3xl" style={projectVars(project.color)}>
      <Link to="/projects" onClick={up} className="hit mb-6 inline-flex items-center gap-1 text-[13px] text-ink-3 hover:text-ink">
        <ArrowLeft size={13} /> {t('nav.projects')}
      </Link>

      <div className="flex items-start gap-3">
        <ProjectDot color={project.color} size={12} className="mt-3.5" />
        <input
          value={project.name}
          onChange={(e) => updateProject(project.id, { name: e.target.value })}
          className="field-bare -ml-2 w-full px-2 py-1 text-[22px] font-medium leading-tight tracking-[-0.02em] md:text-[26px]"
        />
        {!archived && (
          <Button variant="ghost" size="sm" className="mt-2 shrink-0" title={t('focus.startTitle')} onClick={() => navigate(`/focus/${project.id}`, { state: { from: `/projects/${project.id}` } })}>
            <Target size={14} className="pc-text" /> {t('focus.start')}
          </Button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px]">
        <Select value={project.status} onChange={(e) => updateProject(project.id, { status: e.target.value as ProjectStatus })} className="h-8 w-auto text-[13px]">
          <option value="active">{t('project.statusActive')}</option>
          <option value="planned">{t('project.statusPlanned')}</option>
          <option value="someday">{t('project.statusSomeday')}</option>
          <option value="archived">{t('project.statusArchived')}</option>
        </Select>
        <label className="flex items-center gap-2 text-ink-2">
          <Checkbox checked={!!project.private} onChange={(v) => updateProject(project.id, { private: v })} /> {t('privacy.project')}
        </label>
        <label className="flex items-center gap-2 text-ink-2">
          {t('project.due')}
          <DateInput value={project.dueDate ?? ''} onChange={(d) => updateProject(project.id, { dueDate: d || undefined })} className="h-8 w-40 text-[13px]" />
        </label>
        <div className="ml-auto flex flex-wrap items-center gap-1.5 pointer-coarse:ml-0 pointer-coarse:gap-0">
          {PROJECT_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => updateProject(project.id, { color: c })}
              className={cx('swatch h-4 w-4 rounded-full border-2 transition-transform hover:scale-110', project.color === c ? 'border-ink' : 'border-transparent')}
              style={{ background: `var(--c-${c})` }}
            />
          ))}
        </div>
      </div>

      {archived && (
        <div className="mt-6 flex items-center justify-between rounded-xl bg-surface-2 px-4 py-3 text-[13px] text-ink-2">
          <span>{t('project.archivedHint')}</span>
          <Button size="sm" onClick={() => updateProject(project.id, { status: 'active' })}>
            {t('project.unarchive')}
          </Button>
        </div>
      )}

      <div className="mt-8">
        <SectionLabel>{t('project.goals')}</SectionLabel>
        {goals.length === 0 && archived && <p className="text-[13px] text-ink-3">—</p>}
        <ol className="flex flex-col">
          {goals.map((g, i) => (
            <li key={g.id} className="group flex items-center gap-1 rounded-lg px-2 py-0.5 hover:bg-surface-2">
              <span className="tnum w-5 shrink-0 text-[12px] text-ink-3">{i + 1}.</span>
              <input
                value={g.text}
                disabled={archived}
                onChange={(e) => setGoals(goals.map((x) => (x.id === g.id ? { ...x, text: e.target.value } : x)))}
                className="field-bare w-full px-2 py-1 text-[14px] disabled:opacity-70"
              />
              {!archived && (
                <div className="reveal flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <IconButton label="↑" disabled={i === 0} onClick={() => moveGoal(i, -1)}>
                    <ChevronUp size={14} />
                  </IconButton>
                  <IconButton label="↓" disabled={i === goals.length - 1} onClick={() => moveGoal(i, 1)}>
                    <ChevronDown size={14} />
                  </IconButton>
                  <IconButton label={t('common.remove')} onClick={(e) => removeRow(e.currentTarget, () => removeGoal(project.id, g.id))}>
                    <X size={14} />
                  </IconButton>
                </div>
              )}
            </li>
          ))}
        </ol>
        {!archived && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!newGoal.trim()) return
              setGoals([...goals, { id: crypto.randomUUID(), text: newGoal.trim() }])
              setNewGoal('')
            }}
            className="flex items-center gap-2 px-2"
          >
            <Plus size={15} className="shrink-0 text-ink-3" />
            <input value={newGoal} onChange={(e) => setNewGoal(e.target.value)} placeholder={t('project.addGoal')} className="w-full bg-transparent py-1.5 text-[14px] placeholder:text-ink-3 focus:outline-none" />
          </form>
        )}
      </div>

      <div className="mt-8">
        <SectionLabel>{t('project.notes')}</SectionLabel>
        <Textarea value={project.notes ?? ''} onChange={(e) => updateProject(project.id, { notes: e.target.value })} placeholder={t('project.notesPlaceholder')} className="min-h-[72px]" disabled={archived} />
      </div>

      <div className="mt-10">
        <SectionLabel>{t('project.nextAction')}</SectionLabel>
        {next ? (
          <div className="rounded-xl border border-accent/40 bg-accent-soft/60 px-4 py-3">
            <ul>{row(next)}</ul>
          </div>
        ) : hiddenNext ? (
          <p className="text-[13px] text-ink-3">{t('privacy.hiddenNext')}</p>
        ) : project.status === 'active' ? (
          <div className="rounded-xl border border-dashed border-amber/50 bg-amber-soft/40 px-4 py-3 text-[13px] text-amber">{t('project.noNextAction')}</div>
        ) : (
          <p className="text-[13px] text-ink-3">—</p>
        )}
      </div>

      <div className="mt-8">
        <SectionLabel>{t('project.tasks')}</SectionLabel>
        {!archived && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!newTitle.trim()) return
              addTask({ title: newTitle, projectId: project.id, status: (next && !isTicked(next)) || hiddenNext ? 'todo' : 'next' })
              setNewTitle('')
            }}
            className="mb-2 flex items-center gap-2 px-2"
          >
            <Plus size={15} className="text-ink-3" />
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={t('project.addTask')} className="w-full bg-transparent py-1.5 text-[14px] placeholder:text-ink-3 focus:outline-none" />
          </form>
        )}
        <ul className="flex flex-col">{todo.map((x) => row(x, { showMakeNext: true }))}</ul>
        {waiting.length > 0 && (
          <>
            <SectionLabel className="mt-6">{t('status.waiting')}</SectionLabel>
            <ul>{waiting.map((x) => row(x, { showMakeNext: true }))}</ul>
          </>
        )}
        {someday.length > 0 && (
          <>
            <SectionLabel className="mt-6">{t('status.someday')}</SectionLabel>
            <ul>{someday.map((x) => row(x, { showMakeNext: true }))}</ul>
          </>
        )}
        {done.length > 0 && (
          <details className="mt-6">
            <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-[0.12em] text-ink-3">
              {t('project.doneTasks')} · {done.length}
            </summary>
            <ul className="mt-2">{done.map((x) => row(x))}</ul>
          </details>
        )}
      </div>

      <ProjectMeetings project={project} readOnly={archived} />

      <div className="mt-10">
        <SectionLabel>{t('project.plannedTime')}</SectionLabel>
        {myBlocks.length === 0 ? (
          <p className="text-[13px] text-ink-3">{t('project.noPlannedTime')}</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {myBlocks.map((b) => (
              <li key={b.id} className="pc-soft rounded-full px-3 py-1 text-[12px] text-ink-2">
                {fmtWeekday(b.date, locale)} {fmtDate(b.date, locale)} · {b.size * settings.dayCapacityHours} h
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-16 border-t border-line pt-4">
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            if (window.confirm(deleteQuestion())) {
              deleteProject(project.id)
              navigate('/projects')
            }
          }}
        >
          {t('project.delete')}
        </Button>
      </div>
    </div>
  )
}
