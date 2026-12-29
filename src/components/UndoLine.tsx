import { useTranslation } from 'react-i18next'
import { useStore } from '@/store/useStore'
import { useHidePrivate } from '@/store/visible'
import { cx } from './ui'

/** After a deletion, quietly: what is gone and a way back. AppShell lets it expire. */
export default function UndoLine({ className }: { className?: string }) {
  const { t } = useTranslation()
  const last = useStore((s) => s.lastDeletion)
  const undo = useStore((s) => s.undoDeletion)
  const hide = useHidePrivate()
  if (!last) return null
  const name = hide && last.private ? t('undo.privateItem') : last.label || (last.kind === 'block' ? t('week.chores') : t('common.noTitle'))
  return (
    <div role="status" className={cx('flex items-baseline gap-1.5 text-[12px] text-ink-3', className)}>
      <span className="min-w-0 truncate" title={name}>
        {t('undo.deleted', { name })}
      </span>
      <span aria-hidden>·</span>
      <button type="button" onClick={undo} title={t('undo.shortcut')} className="shrink-0 text-ink-2 hover:text-ink hover:underline">
        {t('undo.action')}
      </button>
    </div>
  )
}
