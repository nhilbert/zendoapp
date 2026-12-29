import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { useHidePrivate } from '@/store/visible'
import { cx } from './ui'

/** After a deletion, quietly: what is gone and a way back. AppShell lets it expire. `stacked`: two lines, for the narrow sidebar. */
export default function UndoLine({ className, stacked }: { className?: string; stacked?: boolean }) {
  const { t } = useTranslation()
  const last = useStore((s) => s.lastDeletion)
  const undo = useStore((s) => s.undoDeletion)
  const hide = useHidePrivate()
  // The live region stays in the page, so that a screen reader announces what appears in it.
  if (!last) return <div role="status" className="sr-only" />
  const name = hide && last.private ? t('undo.privateItem') : last.label || (last.kind === 'block' ? t('week.chores') : t('common.noTitle'))
  return (
    <div role="status" className={cx('flex text-[12px] text-ink-3', stacked ? 'flex-col items-start gap-0.5' : 'items-baseline gap-1.5', className)}>
      <span className="min-w-0 max-w-full truncate" title={name}>
        {t('undo.deleted', { name })}
      </span>
      {!stacked && <span aria-hidden>·</span>}
      <button type="button" data-undo onClick={undo} title={t('undo.shortcut')} className="shrink-0 text-ink-2 hover:text-ink hover:underline">
        {t('undo.action')}
      </button>
    </div>
  )
}
