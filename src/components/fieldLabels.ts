import { useTranslation } from 'react-i18next'

/** Label keys per field; per collection where the same field means something else. */
const LABELS: Record<string, string> = {
  too_large: 'sync.fieldTooLarge',
  title: 'task.title',
  description: 'task.description',
  projectId: 'task.project',
  status: 'task.status',
  priority: 'task.priority',
  estimateMinutes: 'task.estimate',
  dueDate: 'task.due',
  plannedDate: 'task.planned',
  plannedStart: 'event.start',
  recurrence: 'task.recurrence',
  recurrenceAnchor: 'task.recurrence',
  regularDates: 'task.recurrence',
  waitingFor: 'task.waitingFor',
  private: 'privacy.private',
  notes: 'task.notes',
  name: 'project.name',
  goals: 'project.goals',
  color: 'project.color',
  date: 'event.date',
  start: 'event.start',
  end: 'event.end',
  allDay: 'event.allDay',
  kind: 'event.kind',
  location: 'event.location',
  availability: 'event.availability',
  joinUrl: 'event.meetingLink',
  text: 'sync.fieldText',
  size: 'sync.fieldSize',
  note: 'sync.fieldNote',
  id: 'sync.fieldId',
  createdAt: 'sync.fieldCreated',
  updatedAt: 'sync.fieldUpdated',
  completedAt: 'sync.fieldCompleted',
  locale: 'settings.language',
  dayCapacityHours: 'settings.capacity',
  workDays: 'settings.workDays',
  workdayStart: 'settings.workday',
  workdayEnd: 'settings.workday',
}
const LABELS_BY_COLLECTION: Record<string, Record<string, string>> = {
  projects: { notes: 'project.notes', status: 'project.status', dueDate: 'project.due' },
  events: { title: 'event.title', projectId: 'event.project' },
  reviews: { notes: 'review.journal' },
}

/** Names a record's field as its form does; one that no form shows keeps its technical name. */
export function useFieldLabel(): (collection: string, field: string) => string {
  const { t } = useTranslation()
  const tk = t as unknown as (key: string) => string
  return (collection, field) => {
    const key = LABELS_BY_COLLECTION[collection]?.[field] ?? LABELS[field]
    return key ? tk(key) : field
  }
}
