import { useId, useLayoutEffect, useRef } from 'react'
import { Check, Square, SquareCheck, SquareMinus } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { TaskState } from '../electron/note-markdown.mjs'

const options = [
  { value: 'pending', label: '未完成', Icon: Square },
  { value: 'done', label: '已完成', Icon: SquareCheck },
  { value: 'cancelled', label: '已取消', Icon: SquareMinus },
] as const

export type TaskMenuTarget = {
  handle: HTMLElement
  marker: number
  status: TaskState
}

type Props = {
  target: TaskMenuTarget
  onSelect: (status: TaskState) => void
  onClose: () => void
}

// CodeMirror owns the drag handle. Use it as the anchor so opening the menu
// does not replace the handle or interfere with a native drag.
export function NoteTaskMenu({ target, onSelect, onClose }: Props) {
  const anchor = useRef(target.handle)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const { handle, status } = target
  useLayoutEffect(() => {
    handle.setAttribute('aria-expanded', 'true')
    handle.setAttribute('aria-controls', id)
    return () => {
      handle.setAttribute('aria-expanded', 'false')
      handle.removeAttribute('aria-controls')
    }
  }, [handle, id])

  function dismiss() {
    onClose()
    handle.focus({ preventScroll: true })
  }

  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          id={id}
          ref={menu}
          className="note-task-menu"
          role="menu"
          aria-label="任务状态"
          side="bottom"
          sideOffset={5}
          align="start"
          alignOffset={-7}
          collisionPadding={8}
          hideWhenDetached
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && handle.contains(event.target)) event.preventDefault()
          }}
          onEscapeKeyDown={(event) => {
            event.stopPropagation()
            dismiss()
          }}
          onKeyDown={(event) => {
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = buttons.findIndex((button) => button === document.activeElement)
            const keys: Record<string, number> = {
              ArrowDown: (index + 1) % buttons.length,
              ArrowUp: (index + buttons.length - 1) % buttons.length,
              Home: 0,
              End: buttons.length - 1,
            }
            if (keys[event.key] !== undefined) {
              event.preventDefault()
              event.stopPropagation()
              buttons[keys[event.key]].focus()
            }
          }}
        >
          <div className="note-task-menu-heading" aria-hidden="true">任务状态</div>
          {options.map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              aria-label={label}
              aria-checked={status === value}
              aria-describedby={value === 'cancelled' ? id + '-hint' : undefined}
              tabIndex={-1}
              onClick={() => value === status ? dismiss() : onSelect(value)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>
                {label}
                {value === 'cancelled' && <small id={id + '-hint'}>不再跟进，保留记录</small>}
              </span>
              {status === value && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
          <Popover.Arrow width={12} height={6} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
