import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  activateAndRevealFolderWorkspace,
  activateAndRevealWorktree
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { PlaneIssue } from '../../../../../shared/plane/plane-types'
import { buildPlaneWorkspaceSource } from '../../../../../shared/new-workspace/workspace-source'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment, Worktree } from '../../../../../shared/worktree/types'

export type PlaneIssueAttachmentRef = Pick<PlaneIssue, 'key' | 'url' | 'siteId'>

function planeAttachmentKey(item: WorkspaceAttachment): string | null {
  if (item.provider !== 'plane') {
    return null
  }
  const value = (item.identifier ?? item.planeIdentifier ?? '').trim()
  return value ? value.toUpperCase() : null
}

function planeAttachmentMatchesIssue(
  item: WorkspaceAttachment,
  issue: PlaneIssueAttachmentRef
): boolean {
  if (planeAttachmentKey(item) !== issue.key.toUpperCase()) {
    return false
  }
  const identity = item.taskSourceContext?.providerIdentity
  if (issue.siteId && identity?.provider === 'plane' && identity.siteId) {
    return identity.siteId === issue.siteId
  }
  return true
}

export function findPlaneIssueWorkspaceAttachment(
  worktrees: readonly Worktree[],
  issue: PlaneIssueAttachmentRef
): Worktree | null {
  return (
    worktrees.find(
      (worktree) =>
        !worktree.isArchived &&
        getWorkspaceAttachments(worktree).some((item) => planeAttachmentMatchesIssue(item, issue))
    ) ?? null
  )
}

/** Focus the workspace already bound to a Plane issue, or start a new one via the prefilled composer. */
export function openPlaneIssueWorkspaceOrStart(
  issue: PlaneIssueAttachmentRef,
  startWorkspace: () => void
): 'opened' | 'started' | 'failed' {
  const state = useAppStore.getState()
  const attached = findPlaneIssueWorkspaceAttachment(
    [...state.allWorktrees(), ...selectFolderWorkspaces(state).map(folderWorkspaceToWorktree)],
    issue
  )
  if (!attached) {
    startWorkspace()
    return 'started'
  }

  const workspaceScope = parseWorkspaceKey(attached.id)
  const activation =
    workspaceScope?.type === 'folder'
      ? activateAndRevealFolderWorkspace(workspaceScope.folderWorkspaceId, {
          navigationIntent: 'user-open',
          ...(attached.hostId ? { executionHostId: attached.hostId } : {})
        })
      : activateAndRevealWorktree(attached.id, {
          navigationIntent: 'user-open',
          ...(attached.hostId ? { executionHostId: attached.hostId } : {})
        })
  if (activation === false) {
    toast.error(
      translate(
        'auto.lib.plane.issue.workspace.open.failed',
        'Unable to open the workspace attached to this Plane issue.'
      )
    )
    return 'failed'
  }
  return 'opened'
}

export function openComposerForPlaneIssue(
  issue: Pick<PlaneIssue, 'key' | 'title' | 'url'>,
  taskSourceContext: TaskSourceContext | null
): void {
  const linkedWorkItem = buildPlaneWorkspaceSource(issue)
  const resolved = getLinkedWorkItemWorkspaceName(linkedWorkItem)
  useAppStore.getState().openModal('new-workspace-composer', {
    linkedWorkItem,
    taskSourceContext,
    prefilledName: resolved?.seedName ?? issue.key.toLowerCase(),
    telemetrySource: 'sidebar'
  })
}
