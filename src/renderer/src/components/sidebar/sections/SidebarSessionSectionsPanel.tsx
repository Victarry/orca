import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SIDEBAR_SESSION_SECTIONS_GROUP_KEY } from '../../../../../shared/sidebar-sections/session-section-types'
import { sanitizeSessionSectionName } from '../../../../../shared/sidebar-sections/session-section-normalization'
import { SessionSectionBlock } from './SessionSectionBlock'
import {
  clearSidebarSectionDrag,
  isDraggingSession,
  readDraggedSessionId
} from './session-section-drag-state'

type SidebarSessionSectionsPanelProps = {
  onOpenSession?: () => void
}

export const SidebarSessionSectionsPanel = React.memo(function SidebarSessionSectionsPanel({
  onOpenSession
}: SidebarSessionSectionsPanelProps): React.JSX.Element {
  const t = useTranslate()
  const sections = useAppStore((s) => s.sidebarSessionSections.sections)
  const createSection = useAppStore((s) => s.createSidebarSessionSection)
  const openDialog = useAppStore((s) => s.openSidebarSessionSectionDialog)
  const panelCollapsed = useAppStore((s) =>
    s.collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)
  )
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const [creatingInline, setCreatingInline] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [isEmptyDropOver, setIsEmptyDropOver] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const now = useNow(30_000)

  useEffect(() => {
    if (!creatingInline) {
      return
    }
    inputRef.current?.focus()
  }, [creatingInline])

  const startInlineCreate = useCallback(() => {
    if (useAppStore.getState().collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)) {
      toggleCollapsedGroup(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)
    }
    setDraftName('')
    setCreatingInline(true)
  }, [toggleCollapsedGroup])

  const commitInlineCreate = useCallback(() => {
    const trimmed = sanitizeSessionSectionName(draftName)
    if (trimmed) {
      createSection(trimmed)
    }
    setDraftName('')
    setCreatingInline(false)
  }, [createSection, draftName])

  const cancelInlineCreate = useCallback(() => {
    setDraftName('')
    setCreatingInline(false)
  }, [])

  const handleEmptyDragOver = (event: React.DragEvent<HTMLElement>): void => {
    if (sections.length > 0 || !isDraggingSession(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setIsEmptyDropOver(true)
  }

  const handleEmptyDragLeave = (event: React.DragEvent<HTMLElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setIsEmptyDropOver(false)
  }

  const handleEmptyDrop = (event: React.DragEvent<HTMLElement>): void => {
    if (sections.length > 0 || !isDraggingSession(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const draggedSessionId = readDraggedSessionId(event.dataTransfer)
    setIsEmptyDropOver(false)
    clearSidebarSectionDrag()
    if (!draggedSessionId) {
      return
    }
    if (useAppStore.getState().collapsedGroups.has(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)) {
      toggleCollapsedGroup(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)
    }
    openDialog({ mode: 'create', pendingSessionIds: [draggedSessionId] })
  }

  const title = t('sidebar.sessionSections.title', 'Sections')
  const newSectionLabel = t('sidebar.sessionSections.newSection', 'New section')
  const panelFoldLabel = panelCollapsed
    ? t('sidebar.sessionSections.expandPanel', 'Expand sections')
    : t('sidebar.sessionSections.collapsePanel', 'Collapse sections')

  return (
    <section
      data-sidebar-session-sections=""
      data-sidebar-session-sections-collapsed={panelCollapsed ? 'true' : undefined}
      aria-label={title}
      onDragOver={handleEmptyDragOver}
      onDragLeave={handleEmptyDragLeave}
      onDrop={handleEmptyDrop}
      className={cn(
        'flex max-h-[45%] min-h-0 shrink-0 flex-col border-b border-worktree-sidebar-border pb-1.5',
        isEmptyDropOver && 'bg-worktree-sidebar-accent/40'
      )}
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-1 px-2">
        <button
          type="button"
          data-sidebar-session-sections-toggle=""
          aria-label={panelFoldLabel}
          aria-expanded={!panelCollapsed}
          onClick={() => toggleCollapsedGroup(SIDEBAR_SESSION_SECTIONS_GROUP_KEY)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md py-1 text-left outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
        >
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              panelCollapsed && '-rotate-90'
            )}
            aria-hidden
          />
          <span className="min-w-0 truncate text-xs font-semibold text-muted-foreground/85 select-none">
            {title}
          </span>
          {sections.length > 0 ? (
            <span className="shrink-0 text-3xs tabular-nums text-muted-foreground/70">
              {sections.length}
            </span>
          ) : null}
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              aria-label={newSectionLabel}
              data-sidebar-session-sections-add=""
              className="size-5"
              onClick={startInlineCreate}
            >
              <Plus className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {newSectionLabel}
          </TooltipContent>
        </Tooltip>
      </div>

      {!panelCollapsed && creatingInline ? (
        <div className="px-2 pb-1">
          <Input
            ref={inputRef}
            density="compact"
            data-sidebar-session-section-inline-input=""
            value={draftName}
            placeholder={t('sidebar.sessionSections.namePlaceholder', 'Section name…')}
            aria-label={t('sidebar.sessionSections.nameLabel', 'Section name')}
            onChange={(event) => setDraftName(event.target.value)}
            onBlur={commitInlineCreate}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitInlineCreate()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelInlineCreate()
              }
            }}
            className="h-7 w-full"
          />
        </div>
      ) : null}

      {!panelCollapsed ? (
        sections.length > 0 ? (
          <div className="worktree-sidebar-scrollbar flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5">
            {sections.map((section, index) => (
              <SessionSectionBlock
                key={section.id}
                section={section}
                index={index}
                sectionCount={sections.length}
                now={now}
                onOpenSession={onOpenSession}
              />
            ))}
          </div>
        ) : !creatingInline ? (
          <div
            data-sidebar-session-sections-empty=""
            className={cn(
              'mx-2 flex flex-col items-start gap-1.5 rounded-md border border-dashed px-2.5 py-2 transition-colors',
              isEmptyDropOver
                ? 'border-worktree-sidebar-ring bg-worktree-sidebar-accent/70 text-worktree-sidebar-accent-foreground'
                : 'border-worktree-sidebar-border/80 bg-worktree-sidebar-foreground/[0.025] text-muted-foreground'
            )}
          >
            <p className="text-2xs leading-relaxed">
              {isEmptyDropOver
                ? t(
                    'sidebar.sessionSections.dropToCreateHint',
                    'Drop session to create a new section'
                  )
                : t(
                    'sidebar.sessionSections.panelEmptyHint',
                    'Click + to create a section, or right-click or drag any session here.'
                  )}
            </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-sidebar-session-sections-empty-create=""
              onClick={startInlineCreate}
            >
              <Plus />
              {newSectionLabel}
            </Button>
          </div>
        ) : null
      ) : null}
    </section>
  )
})
