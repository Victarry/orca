import { JIRA_ISSUE_KEY_PATTERN } from '../jira/jira-issue-url'
import { parseLinearIssueInput } from '../linear/links'
import { isAmbiguousSelfHostedBrowseUrl, PLANE_ISSUE_KEY_PATTERN } from '../plane/plane-issue-url'
import type { WorkspaceAttachment } from '../worktree/types'
import {
  getProvenWorkspaceReferenceIdentity,
  getWorkspaceReferenceIdentifier,
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from './workspace-reference-identity'

export type WorkspaceReferenceQuery =
  | { kind: 'url'; identity: string }
  // Self-hosted /owner/repo/issues/N cannot prove GitHub vs Gitea, so match type+host+path only.
  | { kind: 'issue-url'; route: string }
  // Self-hosted /<prefix>/browse/KEY-1 cannot prove Jira vs Plane without site config; match either.
  | { kind: 'browse-url'; route: string }
  | { kind: 'issue-key'; identifier: string }

function referenceRoute(item: WorkspaceAttachment): string | undefined {
  const identity = getProvenWorkspaceReferenceIdentity(item)
  const parsed: unknown = identity ? JSON.parse(identity) : undefined
  return Array.isArray(parsed) ? JSON.stringify(parsed.slice(1)) : undefined
}

function fallbackIssueUrlRoute(value: string, originalError: unknown): string {
  try {
    const issue = parseWorkspaceReferenceUrl(value, 'github')
    const route = issue.type === 'issue' ? referenceRoute(issue) : undefined
    if (route) {
      return route
    }
  } catch {
    // Re-throw the original URL parsing error below.
  }
  throw originalError
}

export function parseWorkspaceReferenceQuery(input: string): WorkspaceReferenceQuery {
  const value = input.trim()
  const linear = parseLinearIssueInput(value)
  if (
    JIRA_ISSUE_KEY_PATTERN.test(value) ||
    PLANE_ISSUE_KEY_PATTERN.test(value) ||
    (linear && !value.includes('://'))
  ) {
    return { kind: 'issue-key', identifier: value.toUpperCase() }
  }
  try {
    const parsed = parseWorkspaceReferenceUrl(value)
    if (parsed.provider === 'jira' && parsed.url && isAmbiguousSelfHostedBrowseUrl(value)) {
      const route = referenceRoute(parsed)
      if (route) {
        return { kind: 'browse-url', route }
      }
    }
    return { kind: 'url', identity: getWorkspaceReferenceIdentity(parsed) }
  } catch (error) {
    return { kind: 'issue-url', route: fallbackIssueUrlRoute(value, error) }
  }
}

export function matchesWorkspaceReferenceQuery(
  item: WorkspaceAttachment,
  query: WorkspaceReferenceQuery
): boolean {
  if (query.kind === 'url') {
    return getWorkspaceReferenceIdentity(item) === query.identity
  }
  if (query.kind === 'issue-url') {
    return (
      (item.provider === 'github' || item.provider === 'gitea') &&
      referenceRoute(item) === query.route
    )
  }
  if (query.kind === 'browse-url') {
    return (
      (item.provider === 'jira' || item.provider === 'plane') &&
      referenceRoute(item) === query.route
    )
  }
  return (
    item.type === 'issue' &&
    getWorkspaceReferenceIdentifier(item)?.toUpperCase() === query.identifier
  )
}
