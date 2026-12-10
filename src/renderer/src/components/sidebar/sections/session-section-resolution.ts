import type { AppState } from '@/store/types'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import {
  getStructuredAgentSessionTabsByPaneKey,
  type StructuredTab
} from '@/components/native-chat/session/status/structured-agent-session-tabs'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  getWorktreeExecutionHostId,
  isLocalExecutionHost,
  normalizeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  buildHostLabelById,
  getHostContextLabel
} from '../../../../../shared/worktree/row-display/host-context-labels'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../shared/worktree/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

export type ResolvedSectionSession =
  | {
      kind: 'agent'
      paneKey: string
      worktreeId: string
      tabId: string
      executionHostId?: ExecutionHostId
      row: DashboardAgentRow
    }
  | {
      kind: 'structured-tab'
      paneKey: string
      worktreeId: string
      tabId: string
      executionHostId?: ExecutionHostId
      tab: StructuredTab
    }
  | {
      kind: 'terminal-tab'
      paneKey: string
      worktreeId: string
      tabId: string
      executionHostId?: ExecutionHostId
      tab: TerminalTab
    }

export type SessionOriginPresentation = {
  workspaceLabel: string | null
  hostLabel: string | null
  executionHostId?: ExecutionHostId
  canRevealWorkspace: boolean
}

function findTerminalTabById(state: AppState, tabId: string): TerminalTab | null {
  for (const tabs of ownWorkspaceValues(state.tabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.id === tabId) {
        return tab
      }
    }
  }
  return null
}

type KnownWorktreeRecord = Worktree | DetectedWorktreeListResult['worktrees'][number]

function findWorktreeRecord(state: AppState, worktreeId: string): KnownWorktreeRecord | null {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const direct = getIndexedWorktreeMap(worktreesByRepo).get(worktreeId)
  if (direct) {
    return direct
  }
  for (const list of Object.values(selectDetectedWorktreesByRepo(state))) {
    const found = list.worktrees.find((candidate) => candidate.id === worktreeId)
    if (found) {
      return found
    }
  }
  return null
}

function findFolderWorkspaceName(
  state: AppState,
  worktreeId: string
): {
  name: string
  hostId?: ExecutionHostId
} | null {
  const folderWorkspaces = selectFolderWorkspaces(state)
  const found = folderWorkspaces.find(
    (folder) => folder.id === worktreeId || folderWorkspaceKey(folder.id) === worktreeId
  )
  if (!found) {
    return null
  }
  const projectGroup = (state.projectGroups ?? []).find(
    (group) => group.id === found.projectGroupId
  )
  return {
    name: found.name,
    hostId: normalizeExecutionHostId(projectGroup?.executionHostId) ?? undefined
  }
}

export function resolveSectionSessionRecord(
  state: AppState,
  paneKey: string
): ResolvedSectionSession | null {
  const projection = state.agentStatusByPaneKey.projection
  const agentRow = projection.row(paneKey)
  if (agentRow) {
    const worktreeId =
      agentRow.tab.worktreeId || agentRow.entry.worktreeId || projection.rowWorktree(paneKey)
    if (!worktreeId) {
      return null
    }
    const structuredTab = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(
      paneKey
    )
    return {
      kind: 'agent',
      paneKey,
      worktreeId,
      tabId: agentRow.tab.id,
      executionHostId: structuredTab?.executionHostId,
      row: agentRow
    }
  }

  const structuredTab = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(
    paneKey
  )
  if (structuredTab) {
    return {
      kind: 'structured-tab',
      paneKey,
      worktreeId: structuredTab.worktreeId,
      tabId: structuredTab.id,
      executionHostId: structuredTab.executionHostId,
      tab: structuredTab
    }
  }

  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return null
  }
  const terminalTab = findTerminalTabById(state, parsed.tabId)
  if (!terminalTab) {
    return null
  }
  const unifiedMatch = (state.unifiedTabsByWorktree[terminalTab.worktreeId] ?? []).find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === terminalTab.id
  )
  return {
    kind: 'terminal-tab',
    paneKey,
    worktreeId: terminalTab.worktreeId,
    tabId: terminalTab.id,
    executionHostId: unifiedMatch?.executionHostId,
    tab: terminalTab
  }
}

export function resolveSessionOrigin(
  state: AppState,
  worktreeId: string,
  explicitHostId?: ExecutionHostId
): SessionOriginPresentation {
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return {
      workspaceLabel: null,
      hostLabel: null,
      executionHostId: explicitHostId,
      canRevealWorkspace: false
    }
  }

  const repoMap = getIndexedRepoMap(state.repos ?? [])
  const worktree = findWorktreeRecord(state, worktreeId)
  const folder = worktree ? null : findFolderWorkspaceName(state, worktreeId)
  const repo: Repo | undefined = worktree?.repoId ? repoMap.get(worktree.repoId) : undefined

  const executionHostId =
    explicitHostId ??
    (worktree ? getWorktreeExecutionHostId(worktree, repo, 'local') : (folder?.hostId ?? undefined))

  const sshTargets = [
    ...Array.from(state.removedSshTargetLabels ?? [], ([id, label]) => ({ id, label })),
    ...Array.from(state.sshTargetLabels ?? [], ([id, label]) => ({ id, label }))
  ]
  const hostLabelById = buildHostLabelById({
    sshTargets,
    hostSettingOverrides: state.settings?.hostSettingOverrides
  })
  for (const env of state.runtimeEnvironments ?? []) {
    const label = env.name?.trim()
    if (!env.id || !label) {
      continue
    }
    const hostId = normalizeExecutionHostId(env.id) ?? toRuntimeExecutionHostId(env.id)
    if (!hostLabelById.has(hostId)) {
      hostLabelById.set(hostId, label)
    }
  }

  const hostLabel =
    executionHostId && !isLocalExecutionHost(executionHostId)
      ? getHostContextLabel(executionHostId, { hostLabelById })
      : null

  let workspaceLabel: string | null = null
  if (worktree) {
    const wtName = worktree.displayName?.trim() || worktree.branch?.trim() || ''
    const repoName = repo?.displayName?.trim() || ''
    workspaceLabel =
      repoName && wtName && repoName !== wtName
        ? `${repoName} / ${wtName}`
        : wtName || repoName || null
  } else if (folder) {
    workspaceLabel = folder.name
  }

  return {
    workspaceLabel,
    hostLabel,
    executionHostId,
    canRevealWorkspace: Boolean(worktree || folder)
  }
}

export function resolveTerminalTabPrimaryPaneKey(
  state: AppState,
  tabId: string,
  nativeChatSessionId?: string
): string | null {
  if (nativeChatSessionId) {
    return chatPaneKey(nativeChatSessionId)
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  if (layout?.activeLeafId && isTerminalLeafId(layout.activeLeafId)) {
    return makePaneKey(tabId, layout.activeLeafId)
  }
  for (const key of state.agentStatusByPaneKey.projection.tabKeys(tabId)) {
    return key
  }
  if (layout?.ptyIdsByLeafId) {
    for (const leafId of Object.keys(layout.ptyIdsByLeafId)) {
      if (isTerminalLeafId(leafId)) {
        return makePaneKey(tabId, leafId)
      }
    }
  }
  return null
}
