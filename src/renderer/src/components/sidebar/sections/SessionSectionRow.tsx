import React, { useCallback, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ArrowDown, ArrowUp, ExternalLink, PanelRight, SquareTerminal, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useAgentRowConversationNaming } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { getCompactAgentTimestamp } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import { agentAttentionTurnAt } from '@/attention/agent-attention-acknowledgement'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { agentRowDisplayDotState } from '../../../../../shared/agent-row-dot-state'
import { getAgentRowPrimaryText } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { resolveSessionOrigin, type ResolvedSectionSession } from './session-section-resolution'
import {
  activateSectionSession,
  isSectionSessionFocused,
  revealSectionSessionWorkspace
} from './session-section-activation'
import {
  clearSidebarSectionDrag,
  isDraggingSession,
  readDraggedSessionId,
  startSessionDrag
} from './session-section-drag-state'
import { SessionSectionMoveMenuItems } from './SessionSectionMoveMenuItems'

type SessionSectionRowProps = {
  sectionId: string
  session: ResolvedSectionSession
  index: number
  siblingCount: number
  now: number
  onOpenSession?: () => void
  onDropSessionAtIndex: (sessionId: string, targetIndex: number) => void
  onMoveInSection: (sessionId: string, targetIndex: number) => void
}

function SessionSectionAgentTitle({
  session
}: {
  session: Extract<ResolvedSectionSession, { kind: 'agent' }>
}): React.JSX.Element {
  const { name: conversationName, forked } = useAgentRowConversationNaming(session.row)
  const { dotStateOverride } = resolveRowProgramStatus(session.row)
  const dotState = dotStateOverride ?? agentRowDisplayDotState(session.row)
  const primary =
    conversationName ?? getAgentRowPrimaryText(session.row.entry) ?? agentStateLabel(dotState)
  const label = primary || agentStateLabel(dotState)
  return forked && conversationName !== null ? <ForkMarkedName name={label} /> : <>{label}</>
}

export const SessionSectionRow = React.memo(function SessionSectionRow({
  sectionId,
  session,
  index,
  siblingCount,
  now,
  onOpenSession,
  onDropSessionAtIndex,
  onMoveInSection
}: SessionSectionRowProps): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [dropPosition, setDropPosition] = useState<'above' | 'below' | null>(null)
  const removeSessionFromSidebarSection = useAppStore((s) => s.removeSessionFromSidebarSection)
  const acknowledgedAt = useAppStore((s) => s.acknowledgedAgentsByPaneKey[session.paneKey] ?? 0)
  const isFocused = useAppStore((s) => isSectionSessionFocused(s, session))
  const origin = useAppStore(
    useShallow((s) => resolveSessionOrigin(s, session.worktreeId, session.executionHostId))
  )

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen])

  const handleActivate = useCallback(() => {
    activateSectionSession(session, { onOpenSession })
  }, [onOpenSession, session])

  const handleOpenChange = (open: boolean): void => {
    if (open) {
      window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    }
    setMenuOpen(open)
  }

  let dotState: ReturnType<typeof agentRowDisplayDotState> = 'idle'
  let progress: number | undefined
  let isUnvisited = false
  let shortTime: string | null = null
  let agentType: Parameters<typeof AgentTypeIcon>[0]['agentType'] | null = null
  let fallbackTitle = ''

  if (session.kind === 'agent') {
    const resolved = resolveRowProgramStatus(session.row)
    dotState = resolved.dotStateOverride ?? agentRowDisplayDotState(session.row)
    progress = resolved.presentation.progress
    isUnvisited =
      session.row.rowSource === 'live' && acknowledgedAt < agentAttentionTurnAt(session.row.entry)
    const ts = getCompactAgentTimestamp(session.row)
    shortTime = ts === null ? null : formatShortTimeAgo(ts, now)
    agentType = session.row.agentType
  } else if (session.kind === 'structured-tab') {
    agentType = session.tab.agentSessionAgent ?? null
    fallbackTitle =
      session.tab.customLabel?.trim() ||
      session.tab.label.trim() ||
      t('sidebar.sessionSections.chatFallback', 'Agent session')
  } else {
    agentType = session.tab.launchAgent ?? null
    fallbackTitle =
      session.tab.customTitle?.trim() ||
      session.tab.title.trim() ||
      t('sidebar.sessionSections.terminalFallback', 'Terminal')
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isDraggingSession(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const bounds = event.currentTarget.getBoundingClientRect()
    const midY = bounds.top + bounds.height / 2
    setDropPosition(event.clientY < midY ? 'above' : 'below')
  }

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setDropPosition(null)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!isDraggingSession(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const droppedSessionId = readDraggedSessionId(event.dataTransfer)
    const position = dropPosition ?? 'below'
    setDropPosition(null)
    clearSidebarSectionDrag()
    if (!droppedSessionId || droppedSessionId === session.paneKey) {
      return
    }
    onDropSessionAtIndex(droppedSessionId, position === 'above' ? index : index + 1)
  }

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        <div
          role="listitem"
          draggable
          data-session-section-row={session.paneKey}
          data-current={isFocused ? 'true' : undefined}
          aria-current={isFocused ? 'true' : undefined}
          onClick={handleActivate}
          onDragStart={(event) => {
            event.stopPropagation()
            startSessionDrag(event.dataTransfer, session.paneKey, sectionId)
          }}
          onDragEnd={() => {
            setDropPosition(null)
            clearSidebarSectionDrag()
          }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'group/section-session relative flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1 text-left transition-colors outline-none select-none',
            isFocused
              ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
              : 'text-worktree-sidebar-foreground/85 hover:bg-worktree-sidebar-foreground/8'
          )}
        >
          {dropPosition === 'above' ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-1.5 top-0 h-0.5 rounded-full bg-worktree-sidebar-ring"
            />
          ) : null}
          {dropPosition === 'below' ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-worktree-sidebar-ring"
            />
          ) : null}

          <div className="flex min-w-0 items-center gap-1.5">
            <AgentStateDot
              state={dotState}
              size="sm"
              tooltipSide="right"
              progress={progress}
              unread={isUnvisited}
            />
            {agentType ? (
              <span className="inline-flex shrink-0" title={formatAgentTypeLabel(agentType)}>
                <AgentTypeIcon agentType={agentType} size={13} />
              </span>
            ) : (
              <SquareTerminal className="size-3 shrink-0 text-muted-foreground" />
            )}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                handleActivate()
              }}
              className={cn(
                'min-w-0 flex-1 cursor-pointer truncate text-left text-xs leading-4 outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring rounded-xs',
                isUnvisited ? 'font-semibold text-foreground' : 'font-normal',
                isFocused && !isUnvisited && 'text-foreground'
              )}
            >
              {session.kind === 'agent' ? (
                <SessionSectionAgentTitle session={session} />
              ) : (
                fallbackTitle
              )}
            </button>
            {shortTime ? (
              <span
                className={cn(
                  'shrink-0 text-3xs tabular-nums group-hover/section-session:hidden',
                  isFocused ? 'text-foreground/70' : 'text-muted-foreground/65'
                )}
              >
                {shortTime}
              </span>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t('sidebar.sessionSections.removeFromSection', 'Remove from section')}
                  className="hidden size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground group-hover/section-session:inline-flex focus-visible:inline-flex focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={(event) => {
                    event.stopPropagation()
                    removeSessionFromSidebarSection(session.paneKey)
                  }}
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <X className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('sidebar.sessionSections.removeFromSection', 'Remove from section')}
              </TooltipContent>
            </Tooltip>
          </div>

          {origin.workspaceLabel || origin.hostLabel ? (
            <div className="flex min-w-0 items-center gap-1.5 pl-4 text-3xs leading-3.5 text-muted-foreground/75">
              {origin.workspaceLabel ? (
                <span className="min-w-0 truncate" title={origin.workspaceLabel}>
                  {origin.workspaceLabel}
                </span>
              ) : null}
              {origin.hostLabel ? (
                <span
                  className="shrink-0 rounded-sm border border-worktree-sidebar-border/80 bg-worktree-sidebar-foreground/5 px-1 py-px font-mono text-3xs leading-none text-muted-foreground"
                  title={origin.hostLabel}
                >
                  {origin.hostLabel}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-52" onCloseAutoFocus={(event) => event.preventDefault()}>
        <ContextMenuItem onSelect={handleActivate}>
          <PanelRight className="size-3.5 shrink-0" />
          {t('sidebar.sessionSections.openSession', 'Open')}
        </ContextMenuItem>
        {origin.canRevealWorkspace ? (
          <ContextMenuItem onSelect={() => revealSectionSessionWorkspace(session)}>
            <ExternalLink className="size-3.5 shrink-0" />
            {t('sidebar.sessionSections.revealWorkspace', 'Go to workspace')}
          </ContextMenuItem>
        ) : null}
        <SessionSectionMoveMenuItems sessionIds={[session.paneKey]} leadingSeparator />
        {siblingCount > 1 ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={index <= 0}
              onSelect={() => onMoveInSection(session.paneKey, index - 1)}
            >
              <ArrowUp className="size-3.5 shrink-0" />
              {t('sidebar.sessionSections.moveUp', 'Move up')}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={index >= siblingCount - 1}
              onSelect={() => onMoveInSection(session.paneKey, index + 1)}
            >
              <ArrowDown className="size-3.5 shrink-0" />
              {t('sidebar.sessionSections.moveDown', 'Move down')}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
})
