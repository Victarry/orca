import React, { useState } from 'react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  clearSidebarSectionDrag,
  readDraggedSessionId,
  useActiveSidebarSectionDrag
} from './session-section-drag-state'

export function SidebarWorktreeUnassignDropZone({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const activeDrag = useActiveSidebarSectionDrag()
  const removeSessionFromSidebarSection = useAppStore((s) => s.removeSessionFromSidebarSection)
  const [isOver, setIsOver] = useState(false)

  const acceptsUnassign = activeDrag?.kind === 'session' && activeDrag.sourceSectionId !== null

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!acceptsUnassign) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (!isOver) {
      setIsOver(true)
    }
  }

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setIsOver(false)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!acceptsUnassign) {
      return
    }
    event.preventDefault()
    const sessionId = readDraggedSessionId(event.dataTransfer)
    setIsOver(false)
    clearSidebarSectionDrag()
    if (sessionId) {
      removeSessionFromSidebarSection(sessionId)
    }
  }

  return (
    <div
      className={cn(
        'relative flex min-h-0 flex-1 flex-col',
        acceptsUnassign &&
          isOver &&
          'rounded-md ring-1 ring-inset ring-worktree-sidebar-ring/60 bg-worktree-sidebar-accent/30'
      )}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
      {acceptsUnassign && isOver ? (
        <div className="pointer-events-none absolute inset-x-2 top-2 z-30 flex justify-center">
          <span className="rounded-full border border-worktree-sidebar-border bg-popover px-2.5 py-0.5 text-2xs font-medium text-popover-foreground shadow-xs">
            {t('sidebar.sessionSections.dropToUnassign', 'Drop to remove from section')}
          </span>
        </div>
      ) : null}
    </div>
  )
}
