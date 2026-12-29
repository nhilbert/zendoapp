import { useTranslation } from 'react-i18next'

/** "1 Projekt · 3 Aktionen · 2 im Eingang": how much a file or one side of a question holds. */
export function useCounts(): (n: { projects: number; tasks: number; inbox: number; events?: number }) => string {
  const { t } = useTranslation()
  return ({ projects, tasks, inbox, events }) =>
    [t('counts.projects', { count: projects }), t('counts.tasks', { count: tasks }), t('counts.inbox', { count: inbox }), ...(events === undefined ? [] : [t('counts.events', { count: events })])].join(' · ')
}
