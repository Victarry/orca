import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { activateWorktreeAgentPane } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-activation'
import { getFocusedAgentPaneKeyForWorktree } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { resolveSessionOrigin, type ResolvedSectionSession } from './session-section-resolution'

export function isSectionSessionFocused(state: AppState, session: ResolvedSectionSession): boolean {
  if (state.activeWorktreeId !== session.worktreeId) {
    return false
  }
  if (session.kind === 'agent') {
    return getFocusedAgentPaneKeyForWorktree(state, session.worktreeId) === session.paneKey
  }
  if (session.kind === 'structured-tab') {
    const activeTab = state.getActiveTab(session.worktreeId)
    return activeTab?.id === session.tabId
  }
  return state.activeTabType === 'terminal' && state.activeTabId === session.tabId
}

export function activateSectionSession(
  session: ResolvedSectionSession,
  options?: { onOpenSession?: () => void }
): void {
  options?.onOpenSession?.()
  const state = useAppStore.getState()
  const origin = resolveSessionOrigin(state, session.worktreeId, session.executionHostId)

  if (session.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    revealFloatingWorkspacePanel(state)
    const parsed = parsePaneKey(session.paneKey)
    if (parsed) {
      activateTabAndFocusPane(session.tabId, parsed.leafId, {
        ackPaneKeyOnSuccess: session.paneKey,
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true
      })
    }
    return
  }

  if (session.kind === 'agent') {
    activateWorktreeAgentPane(
      session.worktreeId,
      session.tabId,
      session.row.activationPaneKey ?? session.paneKey,
      origin.executionHostId,
      { revealInSidebar: false }
    )
    void viewClaudeAgentFromRow(session.row)
    return
  }

  if (session.kind === 'structured-tab') {
    activateWorktreeAgentPane(
      session.worktreeId,
      session.tabId,
      session.paneKey,
      origin.executionHostId,
      { revealInSidebar: false }
    )
    return
  }

  if (
    activateAndRevealWorkspace(session.worktreeId, {
      executionHostId: origin.executionHostId,
      revealInSidebar: false
    }) === false
  ) {
    return
  }
  const parsed = parsePaneKey(session.paneKey)
  activateTabAndFocusPane(session.tabId, parsed?.leafId ?? null, {
    ackPaneKeyOnSuccess: session.paneKey,
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
  if (parsed) {
    activateTerminalTabOnOwner(session.worktreeId, session.tabId, parsed.leafId)
  }
}

export function revealSectionSessionWorkspace(session: ResolvedSectionSession): void {
  const state = useAppStore.getState()
  const origin = resolveSessionOrigin(state, session.worktreeId, session.executionHostId)
  if (!origin.canRevealWorkspace) {
    return
  }
  jumpToWorktreeFromSidebar(session.worktreeId, { executionHostId: origin.executionHostId })
}
