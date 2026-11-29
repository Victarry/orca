import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '@/components/ui/input'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import type { SessionSection } from '../../../../../shared/sidebar-sections/session-section-types'
import { sanitizeSessionSectionName } from '../../../../../shared/sidebar-sections/session-section-normalization'
import { useSectionVisibleSessions } from './use-section-visible-sessions'
import { SessionSectionRow } from './SessionSectionRow'
import {
  SessionSectionHeaderContextMenuContent,
  SessionSectionHeaderDropdown
} from './SessionSectionMenu'
import {
  clearSidebarSectionDrag,
  isDraggingSection,
  isDraggingSession,
  readDraggedSectionId,
  readDraggedSessionId,
  startSectionDrag
} from './session-section-drag-state'

type SessionSectionBlockProps = {
  section: SessionSection
  index: number
  sectionCount: number
  now: number
  onOpenSession?: () => void
}

export const SessionSectionBlock = React.memo(function SessionSectionBlock({
  section,
  index,
  sectionCount,
  now,
  onOpenSession
}: SessionSectionBlockProps): React.JSX.Element {
  const t = useTranslate()
  const toggleCollapsed = useAppStore((s) => s.toggleSidebarSessionSectionCollapsed)
  const renameSection = useAppStore((s) => s.renameSidebarSessionSection)
  const moveSectionByDelta = useAppStore((s) => s.moveSidebarSessionSectionByDelta)
  const moveSection = useAppStore((s) => s.moveSidebarSessionSection)
  const assignSession = useAppStore((s) => s.assignSessionToSidebarSection)
  const reorderSession = useAppStore((s) => s.reorderSessionInSidebarSection)
  const openDialog = useAppStore((s) => s.openSidebarSessionSectionDialog)

  const { sessions, activeCount, leadState } = useSectionVisibleSessions(section)
  const collapsed = section.collapsed === true

  const [isRenaming, setIsRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState(section.name)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [isSessionDropOver, setIsSessionDropOver] = useState(false)
  const [sectionDropPosition, setSectionDropPosition] = useState<'above' | 'below' | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!isRenaming) {
      return
    }
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
  }, [isRenaming])

  useEffect(() => {
    if (!contextMenuOpen) {
      return
    }
    const closeMenu = (): void => setContextMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [contextMenuOpen])

  const beginInlineRename = useCallback(() => {
    setRenameDraft(section.name)
    setIsRenaming(true)
  }, [section.name])

  const commitInlineRename = useCallback(() => {
    const trimmed = sanitizeSessionSectionName(renameDraft)
    if (trimmed && trimmed !== section.name) {
      renameSection(section.id, trimmed)
    }
    setIsRenaming(false)
  }, [renameDraft, renameSection, section.id, section.name])

  const cancelInlineRename = useCallback(() => {
    setRenameDraft(section.name)
    setIsRenaming(false)
  }, [section.name])

  // Map a visible row index back to the persisted sessionIds index so hidden offline IDs keep their order.
  const resolvePersistedInsertIndex = useCallback(
    (visibleTargetIndex: number): number => {
      if (visibleTargetIndex <= 0) {
        const firstVisible = sessions[0]
        return firstVisible ? Math.max(0, section.sessionIds.indexOf(firstVisible.paneKey)) : 0
      }
      if (visibleTargetIndex >= sessions.length) {
        return section.sessionIds.length
      }
      const anchor = sessions[visibleTargetIndex]
      const persistedIndex = section.sessionIds.indexOf(anchor.paneKey)
      return persistedIndex === -1 ? section.sessionIds.length : persistedIndex
    },
    [section.sessionIds, sessions]
  )

  const handleDropSessionAtIndex = useCallback(
    (sessionId: string, visibleTargetIndex: number) => {
      const targetIndex = resolvePersistedInsertIndex(visibleTargetIndex)
      const existingIndex = section.sessionIds.indexOf(sessionId)
      const adjustedIndex =
        existingIndex !== -1 && existingIndex < targetIndex ? targetIndex - 1 : targetIndex
      assignSession(sessionId, section.id, adjustedIndex)
    },
    [assignSession, resolvePersistedInsertIndex, section.id, section.sessionIds]
  )

  const handleMoveInSection = useCallback(
    (sessionId: string, visibleTargetIndex: number) => {
      const clampedVisible = Math.max(0, Math.min(sessions.length - 1, visibleTargetIndex))
      const anchor = sessions[clampedVisible]
      if (!anchor) {
        return
      }
      const persistedIndex = section.sessionIds.indexOf(anchor.paneKey)
      if (persistedIndex === -1) {
        return
      }
      reorderSession(section.id, sessionId, persistedIndex)
    },
    [reorderSession, section.id, section.sessionIds, sessions]
  )

  const handleSectionDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isDraggingSection(event.dataTransfer)) {
      const draggedSectionId = readDraggedSectionId(event.dataTransfer)
      if (draggedSectionId === section.id) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      const bounds = event.currentTarget.getBoundingClientRect()
      setSectionDropPosition(event.clientY < bounds.top + bounds.height / 2 ? 'above' : 'below')
      setIsSessionDropOver(false)
      return
    }
    if (isDraggingSession(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      setIsSessionDropOver(true)
      setSectionDropPosition(null)
    }
  }

  const handleSectionDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setIsSessionDropOver(false)
    setSectionDropPosition(null)
  }

  const handleSectionDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (isDraggingSection(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
      const draggedSectionId = readDraggedSectionId(event.dataTransfer)
      const position = sectionDropPosition ?? 'below'
      setSectionDropPosition(null)
      clearSidebarSectionDrag()
      if (!draggedSectionId || draggedSectionId === section.id) {
        return
      }
      const sectionsState = useAppStore.getState().sidebarSessionSections.sections
      const fromIndex = sectionsState.findIndex((item) => item.id === draggedSectionId)
      if (fromIndex === -1) {
        return
      }
      const rawTarget = position === 'above' ? index : index + 1
      const targetIndex = fromIndex < rawTarget ? rawTarget - 1 : rawTarget
      moveSection(draggedSectionId, targetIndex)
      return
    }
    if (isDraggingSession(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
      const draggedSessionId = readDraggedSessionId(event.dataTransfer)
      setIsSessionDropOver(false)
      clearSidebarSectionDrag()
      if (draggedSessionId) {
        assignSession(draggedSessionId, section.id)
      }
    }
  }

  const handleContextOpenChange = (open: boolean): void => {
    if (open) {
      window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    }
    setContextMenuOpen(open)
  }

  const foldAriaLabel = collapsed
    ? t('sidebar.sessionSections.expandSection', 'Expand {{name}}', { name: section.name })
    : t('sidebar.sessionSections.collapseSection', 'Collapse {{name}}', { name: section.name })

  const actionProps = {
    canMoveUp: index > 0,
    canMoveDown: index < sectionCount - 1,
    onRename: beginInlineRename,
    onMoveUp: () => moveSectionByDelta(section.id, -1),
    onMoveDown: () => moveSectionByDelta(section.id, 1),
    onDelete: () => openDialog({ mode: 'delete', sectionId: section.id })
  }

  return (
    <div
      data-session-section-block={section.id}
      onDragOver={handleSectionDragOver}
      onDragLeave={handleSectionDragLeave}
      onDrop={handleSectionDrop}
      className={cn(
        'relative flex min-w-0 flex-col rounded-md transition-colors',
        isSessionDropOver &&
          'bg-worktree-sidebar-accent/70 ring-1 ring-inset ring-worktree-sidebar-ring/60'
      )}
    >
      {sectionDropPosition === 'above' ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-1 top-0 z-10 h-0.5 rounded-full bg-worktree-sidebar-ring"
        />
      ) : null}
      {sectionDropPosition === 'below' ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-1 bottom-0 z-10 h-0.5 rounded-full bg-worktree-sidebar-ring"
        />
      ) : null}

      <ContextMenu open={contextMenuOpen} onOpenChange={handleContextOpenChange}>
        <ContextMenuTrigger asChild>
          <div
            draggable={!isRenaming && sectionCount > 1}
            data-session-section-header={section.id}
            onDragStart={(event) => {
              if (isRenaming || sectionCount <= 1) {
                return
              }
              event.stopPropagation()
              startSectionDrag(event.dataTransfer, section.id)
            }}
            onDragEnd={() => {
              setSectionDropPosition(null)
              setIsSessionDropOver(false)
              clearSidebarSectionDrag()
            }}
            className="group/section-row flex h-7 min-w-0 items-center gap-1 rounded-md px-1 hover:bg-worktree-sidebar-foreground/6"
          >
            {isRenaming ? (
              <div className="flex min-w-0 flex-1 items-center gap-1 pl-1">
                <Input
                  ref={renameInputRef}
                  density="compact"
                  data-session-section-rename-input=""
                  value={renameDraft}
                  aria-label={t('sidebar.sessionSections.nameLabel', 'Section name')}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onBlur={commitInlineRename}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitInlineRename()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      cancelInlineRename()
                    }
                  }}
                  className="h-6 min-w-0 flex-1"
                />
              </div>
            ) : (
              <>
                <button
                  type="button"
                  aria-label={foldAriaLabel}
                  aria-expanded={!collapsed}
                  onClick={() => toggleCollapsed(section.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm py-0.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
                >
                  <ChevronDown
                    className={cn(
                      'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                      collapsed && '-rotate-90'
                    )}
                    aria-hidden
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-xs font-semibold text-worktree-sidebar-foreground/90"
                    title={section.name}
                  >
                    {section.name}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1 pr-0.5">
                  {leadState && collapsed ? (
                    <AgentStateDot state={leadState} size="sm" tooltipSide="right" />
                  ) : null}
                  <span
                    className="text-3xs tabular-nums text-muted-foreground/75"
                    title={
                      activeCount > 0
                        ? t('sidebar.sessionSections.activeCount', '{{count}} active', {
                            count: activeCount,
                            defaultValue_one: '{{count}} active'
                          })
                        : undefined
                    }
                  >
                    {activeCount > 0 ? `${activeCount}/${sessions.length}` : sessions.length}
                  </span>
                  <SessionSectionHeaderDropdown {...actionProps} />
                </div>
              </>
            )}
          </div>
        </ContextMenuTrigger>
        <SessionSectionHeaderContextMenuContent {...actionProps} />
      </ContextMenu>

      {!collapsed ? (
        <div role="list" className="flex min-w-0 flex-col gap-0.5 pl-1 pb-1">
          {sessions.length > 0 ? (
            sessions.map((session, rowIndex) => (
              <SessionSectionRow
                key={session.paneKey}
                sectionId={section.id}
                session={session}
                index={rowIndex}
                siblingCount={sessions.length}
                now={now}
                onOpenSession={onOpenSession}
                onDropSessionAtIndex={handleDropSessionAtIndex}
                onMoveInSection={handleMoveInSection}
              />
            ))
          ) : (
            <div className="px-2 py-1 text-2xs text-muted-foreground/60">
              {isSessionDropOver
                ? t('sidebar.sessionSections.dropToAssignHint', 'Drop session here')
                : t('sidebar.sessionSections.emptyHint', 'No active sessions')}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
})
