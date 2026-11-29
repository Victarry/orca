import type {
  PlaneComment,
  PlaneConnectionStatus,
  PlaneCreateIssueResult,
  PlaneIssue,
  PlaneProject,
  PlaneState
} from '../../shared/plane/plane-types'

export function formatPlaneConnections(status: PlaneConnectionStatus): string {
  const sites = status.sites ?? []
  if (sites.length === 0) {
    return status.credentialError
      ? `${status.credentialError}\nNo connected Plane sites.`
      : 'No connected Plane sites. Use `orca plane connection add --base-url <url> --workspace <slug> --api-key-file <path>` or Settings > Integrations.'
  }
  return [
    ...sites.map(
      (site) =>
        `${site.id}\t${site.displayName}\t${site.baseUrl}/${site.workspaceSlug}${status.selectedSiteId === site.id ? '\t(selected)' : ''}`
    ),
    ...(status.credentialError ? [status.credentialError] : [])
  ].join('\n')
}

export function formatPlaneProjectList(projects: PlaneProject[]): string {
  if (projects.length === 0) {
    return 'No Plane projects.'
  }
  return projects
    .map((project) => `${project.identifier}\t${project.id}\t${project.name}`)
    .join('\n')
}

export function formatPlaneStateList(states: PlaneState[]): string {
  if (states.length === 0) {
    return 'No Plane states.'
  }
  return states.map((state) => `${state.id}\t${state.group}\t${state.name}`).join('\n')
}

export function formatPlaneIssueList(issues: PlaneIssue[]): string {
  if (issues.length === 0) {
    return 'No Plane issues.'
  }
  return issues
    .map(
      (issue) =>
        `${issue.key}\t${issue.state.name}\t${issue.priority}\t${issue.assignees.map((a) => a.displayName).join(', ') || 'unassigned'}\t${issue.title}`
    )
    .join('\n')
}

export function formatPlaneCommentList(comments: PlaneComment[]): string {
  if (comments.length === 0) {
    return 'No comments.'
  }
  return comments
    .map((comment) =>
      [`${comment.actor?.displayName ?? 'unknown'} — ${comment.createdAt}`, comment.body].join('\n')
    )
    .join('\n\n')
}

export function formatPlaneIssueDetail(issue: PlaneIssue, comments: PlaneComment[]): string {
  const lines = [
    `${issue.key} ${issue.title}`,
    `URL: ${issue.url}`,
    ...(issue.projectUrl ? [`Web URL: ${issue.projectUrl}`] : []),
    `State: ${issue.state.name} (${issue.state.group})`,
    `Priority: ${issue.priority}`,
    `Project: ${issue.project.identifier} ${issue.project.name}`,
    `Assignees: ${issue.assignees.map((a) => a.displayName).join(', ') || 'unassigned'}`
  ]
  if (issue.labels.length > 0) {
    lines.push(`Labels: ${issue.labels.map((label) => label.name).join(', ')}`)
  }
  if (issue.siteName) {
    lines.push(`Site: ${issue.siteName}`)
  }
  lines.push(`Updated: ${issue.updatedAt}`)
  if (issue.description) {
    lines.push('', issue.description)
  }
  if (comments.length > 0) {
    lines.push('', `Comments (${comments.length}):`, formatPlaneCommentList(comments))
  }
  return lines.join('\n')
}

export function formatPlaneCreate(result: Extract<PlaneCreateIssueResult, { ok: true }>): string {
  return [`Created ${result.key}`, `URL: ${result.url}`].join('\n')
}
