import React, { useState } from 'react'
import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

type SessionSectionActionCallbacks = {
  canMoveUp: boolean
  canMoveDown: boolean
  onRename: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onDelete: () => void
}

export function SessionSectionHeaderDropdown({
  canMoveUp,
  canMoveDown,
  onRename,
  onMoveUp,
  onMoveDown,
  onDelete
}: SessionSectionActionCallbacks): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <span
        className={cn(
          'inline-flex opacity-0 transition-opacity group-hover/section-row:opacity-100 focus-within:opacity-100',
          open && 'opacity-100'
        )}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            aria-label={t('sidebar.sessionSections.sectionActions', 'Section actions')}
            className="size-5"
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
      </span>
      <DropdownMenuContent side="bottom" align="end" className="w-44">
        <DropdownMenuItem onSelect={onRename}>
          <Pencil className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.rename', 'Rename')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canMoveUp} onSelect={onMoveUp}>
          <ArrowUp className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.moveUp', 'Move up')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canMoveDown} onSelect={onMoveDown}>
          <ArrowDown className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.moveDown', 'Move down')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.delete', 'Delete section')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SessionSectionHeaderContextMenuContent({
  canMoveUp,
  canMoveDown,
  onRename,
  onMoveUp,
  onMoveDown,
  onDelete
}: SessionSectionActionCallbacks): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuContent className="w-44" onCloseAutoFocus={(event) => event.preventDefault()}>
      <ContextMenuItem onSelect={onRename}>
        <Pencil className="size-3.5 shrink-0" />
        {t('sidebar.sessionSections.rename', 'Rename')}
      </ContextMenuItem>
      <ContextMenuItem disabled={!canMoveUp} onSelect={onMoveUp}>
        <ArrowUp className="size-3.5 shrink-0" />
        {t('sidebar.sessionSections.moveUp', 'Move up')}
      </ContextMenuItem>
      <ContextMenuItem disabled={!canMoveDown} onSelect={onMoveDown}>
        <ArrowDown className="size-3.5 shrink-0" />
        {t('sidebar.sessionSections.moveDown', 'Move down')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={onDelete}>
        <Trash2 className="size-3.5 shrink-0" />
        {t('sidebar.sessionSections.delete', 'Delete section')}
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
