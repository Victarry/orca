import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorktreeCardPlaneIssueDisplay } from '../metadata/worktree-card-meta-types'

function withoutRepeatedPlaneIdentifier(title: string, identifier: string): string {
  const escapedIdentifier = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripped = title
    .replace(new RegExp(`^${escapedIdentifier}(?:\\s*[:—-]\\s*|\\s+)`, 'i'), '')
    .trim()
  return stripped || title
}

export function getWorktreeCardPlaneIssueDisplay(
  worktree: Pick<Worktree, 'linkedWorkItem' | 'linkedItems'>
): WorktreeCardPlaneIssueDisplay | null {
  const item = worktree.linkedWorkItem
  if (item?.provider === 'plane' && item.type === 'issue') {
    const identifier = item.planeIdentifier ?? String(item.number)
    return {
      identifier,
      title: withoutRepeatedPlaneIdentifier(item.title, identifier),
      url: item.url
    }
  }
  const attachment = getWorkspaceAttachments(worktree).find(
    (entry) => entry.provider === 'plane' && entry.type === 'issue'
  )
  if (!attachment) {
    return null
  }
  const identifier =
    attachment.identifier ?? attachment.planeIdentifier ?? String(attachment.number)
  return {
    identifier,
    title: withoutRepeatedPlaneIdentifier(attachment.title ?? identifier, identifier),
    url: attachment.url ?? ''
  }
}

export function getConfiguredWorktreeCardPlaneIssueDisplay(
  worktree: Pick<Worktree, 'linkedWorkItem' | 'linkedItems'>,
  properties: readonly WorktreeCardProperty[]
): WorktreeCardPlaneIssueDisplay | null {
  return properties.includes('plane-issue') ? getWorktreeCardPlaneIssueDisplay(worktree) : null
}
