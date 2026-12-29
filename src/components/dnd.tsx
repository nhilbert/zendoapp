import { type CSSProperties, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  type Active,
  type CollisionDetection,
  KeyboardSensor,
  type DndContextProps,
  MouseSensor,
  type Over,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { type Direction, useSwipe } from './gestures'
import { cx } from './ui'

/**
 * Mouse: drag after 6 px. Touch: press and hold 250 ms, so a normal swipe still scrolls.
 * Keyboard: Space picks up; Enter is free to open the item.
 */
export function useDndSensors() {
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter', 'Tab'] } }),
  )
}

/**
 * What a screen reader hears while dragging, for every DndContext: the item and the target by the `label`
 * in their data (Draggable and Droppable set it), never by id.
 */
export function useDndAccessibility(): NonNullable<DndContextProps['accessibility']> {
  const { t } = useTranslation()
  return useMemo(() => {
    const label = (x: Active | Over) => String(x.data.current?.label ?? '')
    return {
      screenReaderInstructions: { draggable: t('dnd.instructions') },
      announcements: {
        onDragStart: ({ active }) => t('dnd.picked', { item: label(active) }),
        onDragOver: ({ active, over }) => (over ? t('dnd.over', { item: label(active), target: label(over) }) : t('dnd.overNothing', { item: label(active) })),
        onDragEnd: ({ active, over }) => (over ? t('dnd.dropped', { item: label(active), target: label(over) }) : t('dnd.droppedNothing', { item: label(active) })),
        onDragCancel: ({ active }) => t('dnd.cancelled', { item: label(active) }),
      },
    }
  }, [t])
}

/** Pointer-precise where possible, rectangle overlap as fallback. */
export const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args)
  return within.length ? within : rectIntersection(args)
}

/**
 * A card that can be dragged and, with onClick, opened (click or Enter). Keys pressed in a control inside it
 * (checkbox, size, remove) belong to that control: only the card itself starts a drag or opens.
 */
export function Draggable({
  id,
  label,
  children,
  className,
  disabled,
  onClick,
}: {
  id: string
  /** its title, for the announcements while dragging */
  label: string
  children: ReactNode
  className?: string
  disabled?: boolean
  onClick?: () => void
}) {
  const { t } = useTranslation()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id, data: { label }, disabled, attributes: { roleDescription: t('dnd.role') } })
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // the keyboard sensor ignores keys from inside: the card is registered as its own activator
    listeners?.onKeyDown?.(e)
    if (e.key !== 'Enter' || e.target !== e.currentTarget || isDragging || !onClick) return
    e.preventDefault()
    onClick()
  }
  return (
    <div
      ref={(el) => {
        setNodeRef(el)
        setActivatorNodeRef(el)
      }}
      {...listeners}
      {...attributes}
      onKeyDown={onKeyDown}
      onClick={onClick}
      className={cx('touch-manipulation select-none [-webkit-touch-callout:none]', isDragging && 'opacity-40', !disabled && 'cursor-grab active:cursor-grabbing', className)}
    >
      {children}
    </div>
  )
}

export function Droppable({
  id,
  label,
  children,
  className,
  overClassName,
}: {
  id: string
  /** what the place is called, for the announcements while dragging */
  label: string
  children?: ReactNode
  className?: string
  overClassName?: string
}) {
  const { setNodeRef, isOver } = useDroppable({ id, data: { label } })
  return (
    <div ref={setNodeRef} className={cx(className, isOver && overClassName)}>
      {children}
    </div>
  )
}

/**
 * A row to swipe: right calls onRight, left calls onLeft. It moves with the finger over a tinted ground that says
 * what letting go would do – strongly once it would. Mouse and pen are left to drag and drop.
 * The caller positions it (`relative` or `absolute`).
 */
export function Swipeable({ children, className, style, right, left, disabled }: { disabled?: boolean; children: ReactNode; className?: string; style?: CSSProperties; right: { label: string; run: () => void }; left: { label: string; run: () => void } }) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ d: number; dir: Direction; ready: boolean } | null>(null)
  const [settling, setSettling] = useState(false)
  useSwipe(ref, disabled ? null : {
    directions: ['right', 'left'],
    holds: true,
    onMove: (d, dir, ready) => {
      setSettling(false)
      setAt({ d, dir, ready })
    },
    onEnd: (dir) => {
      setSettling(true)
      const width = ref.current?.offsetWidth ?? 0
      setAt((now) => now && { ...now, d: dir ? width : 0, ready: !!dir })
      window.setTimeout(() => {
        if (dir) (dir === 'right' ? right : left).run()
        setSettling(false)
        setAt(null)
      }, 160)
    },
  })
  const toRight = at?.dir === 'right'
  return (
    <div ref={ref} className={cx('overflow-hidden touch-pan-y', className)} style={style}>
      {at && (
        <div aria-hidden className={cx('absolute inset-0 flex items-center rounded-[inherit] px-3 text-[12px]', toRight ? 'justify-start bg-accent-soft' : 'justify-end bg-surface-3', at.ready ? 'font-medium text-ink' : 'text-ink-2')}>
          {(toRight ? right : left).label}
        </div>
      )}
      <div className={cx('relative h-full', at && 'bg-paper', settling && 'transition-transform duration-150 ease-out')} style={at ? { transform: `translateX(${toRight ? at.d : -at.d}px)` } : undefined}>
        {children}
      </div>
    </div>
  )
}
