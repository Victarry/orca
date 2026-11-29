import type { PlaneIssue, PlaneSite } from './plane-types'

export const PLANE_ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/
export const PLANE_WORKSPACE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]*$/i
const PLANE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ParsedPlaneIssueUrl =
  | {
      kind: 'browse'
      origin: string
      basePath: string
      workspaceSlug: string
      issueKey: string
    }
  | {
      kind: 'project-issue'
      origin: string
      basePath: string
      workspaceSlug: string
      projectId: string
      issueId: string
    }

export function isPlaneIssueKey(value: string): boolean {
  return PLANE_ISSUE_KEY_PATTERN.test(value.trim())
}

export function parsePlaneIssueKey(value: string): {
  key: string
  projectIdentifier: string
  sequenceId: number
} | null {
  const trimmed = value.trim()
  const match = /^([A-Za-z][A-Za-z0-9]*)-([1-9]\d*)$/.exec(trimmed)
  if (!match) {
    return null
  }
  const sequenceId = Number(match[2])
  if (!Number.isSafeInteger(sequenceId) || sequenceId <= 0) {
    return null
  }
  const projectIdentifier = match[1].toUpperCase()
  return {
    key: `${projectIdentifier}-${sequenceId}`,
    projectIdentifier,
    sequenceId
  }
}

export function normalizePlaneBaseUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error('Plane base URL is required.')
  }
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withProtocol)
  } catch {
    throw new Error('Enter a valid HTTP or HTTPS Plane base URL.')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Plane base URL must use HTTP or HTTPS without embedded credentials.')
  }
  if (url.search || url.hash) {
    throw new Error('Plane base URL must not include a query string or fragment.')
  }
  url.pathname = normalizePath(url.pathname)
  return url.toString().replace(/\/+$/, '')
}

export function normalizePlaneWorkspaceSlug(value: string): string {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed || !PLANE_WORKSPACE_SLUG_PATTERN.test(trimmed)) {
    throw new Error('Enter a valid Plane workspace slug (letters, numbers, hyphens, underscores).')
  }
  return trimmed
}

export function buildPlaneIssueBrowseUrl(
  baseUrl: string,
  workspaceSlug: string,
  issueKey: string
): string {
  return `${baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(workspaceSlug)}/browse/${encodeURIComponent(issueKey.toUpperCase())}/`
}

export function buildPlaneProjectIssueUrl(
  baseUrl: string,
  workspaceSlug: string,
  projectId: string,
  issueId: string
): string {
  return `${baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issueId)}`
}

export function parsePlaneIssueUrl(value: string): ParsedPlaneIssueUrl | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    return null
  }
  const pathname = normalizePath(url.pathname)

  // Standard Plane CE web URL: /<basePath>/<workspace>/projects/<projectUuid>/(issues|work-items)/<issueUuid>
  const projectIssue =
    /^(.*)\/([^/]+)\/projects\/([^/]+)\/(?:issues|work-items)\/([^/]+)(?:\/.*)?$/i.exec(pathname)
  if (
    projectIssue &&
    PLANE_WORKSPACE_SLUG_PATTERN.test(projectIssue[2]) &&
    PLANE_UUID_PATTERN.test(projectIssue[3]) &&
    PLANE_UUID_PATTERN.test(projectIssue[4])
  ) {
    return {
      kind: 'project-issue',
      origin: url.origin.toLowerCase(),
      basePath: normalizePath(projectIssue[1]),
      workspaceSlug: projectIssue[2],
      projectId: projectIssue[3].toLowerCase(),
      issueId: projectIssue[4].toLowerCase()
    }
  }

  // Plane CE browse short link: /<basePath>/<workspace>/browse/<PROJECT_KEY>-<seq>
  const browse = /^(.*)\/([^/]+)\/browse\/([^/]+)$/i.exec(pathname)
  if (
    browse &&
    PLANE_WORKSPACE_SLUG_PATTERN.test(browse[2]) &&
    PLANE_ISSUE_KEY_PATTERN.test(browse[3])
  ) {
    return {
      kind: 'browse',
      origin: url.origin.toLowerCase(),
      basePath: normalizePath(browse[1]),
      workspaceSlug: browse[2],
      issueKey: browse[3].toUpperCase()
    }
  }

  return null
}

/** True only for the unambiguous Plane project/issue UUID URL format. */
export function isUnambiguousPlaneIssueUrl(value: string): boolean {
  return parsePlaneIssueUrl(value)?.kind === 'project-issue'
}

export function getPlaneSiteIdentity(
  site: Pick<PlaneSite, 'baseUrl' | 'workspaceSlug'>
): { origin: string; basePath: string; workspaceSlug: string } | null {
  let url: URL
  try {
    url = new URL(site.baseUrl.trim())
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    return null
  }
  return {
    origin: url.origin.toLowerCase(),
    basePath: normalizePath(url.pathname),
    workspaceSlug: site.workspaceSlug.trim().toLowerCase()
  }
}

export function getMatchingPlaneSites(
  parsed: ParsedPlaneIssueUrl,
  sites: readonly PlaneSite[]
): PlaneSite[] {
  const parsedWorkspace = parsed.workspaceSlug.toLowerCase()
  return sites.filter((site) => {
    const identity = getPlaneSiteIdentity(site)
    return (
      identity !== null &&
      identity.origin === parsed.origin &&
      identity.basePath === parsed.basePath &&
      identity.workspaceSlug === parsedWorkspace
    )
  })
}

export function isResolvedPlaneIssueMatch(
  parsed: ParsedPlaneIssueUrl,
  site: PlaneSite,
  issue: PlaneIssue
): boolean {
  if (issue.siteId && issue.siteId !== site.id) {
    return false
  }
  if (getMatchingPlaneSites(parsed, [site]).length !== 1) {
    return false
  }
  if (parsed.kind === 'browse') {
    return issue.key.toUpperCase() === parsed.issueKey
  }
  return (
    issue.id.toLowerCase() === parsed.issueId && issue.project.id.toLowerCase() === parsed.projectId
  )
}

export function toPlaneWorkspaceAttachmentFromUrl(
  url: URL,
  providerHint?: string
): {
  provider: 'plane'
  type: 'issue'
  number: 0
  identifier: string
  planeIdentifier: string
  url: string
} | null {
  if ((providerHint && providerHint !== 'plane') || url.pathname.includes('/repos/')) {
    return null
  }
  const plane = parsePlaneIssueUrl(url.href)
  if (!plane || (plane.kind !== 'project-issue' && providerHint !== 'plane')) {
    return null
  }
  const normalized = new URL(url.href)
  if (plane.kind === 'browse') {
    normalized.pathname = `${plane.basePath}/${plane.workspaceSlug}/browse/${plane.issueKey}`
    return {
      provider: 'plane',
      type: 'issue',
      number: 0,
      identifier: plane.issueKey,
      planeIdentifier: plane.issueKey,
      url: normalized.href
    }
  }
  normalized.pathname = `${plane.basePath}/${plane.workspaceSlug}/projects/${plane.projectId}/issues/${plane.issueId}`
  return {
    provider: 'plane',
    type: 'issue',
    number: 0,
    identifier: plane.issueId,
    planeIdentifier: plane.issueId,
    url: normalized.href
  }
}

export function isAmbiguousSelfHostedBrowseUrl(url: string): boolean {
  try {
    return (
      parsePlaneIssueUrl(url)?.kind === 'browse' &&
      !/\.(?:atlassian\.net|jira\.com)$/i.test(new URL(url).hostname)
    )
  } catch {
    return false
  }
}

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/g, '')
  return trimmed === '/' ? '' : trimmed
}
