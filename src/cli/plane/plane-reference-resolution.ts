import type { PlaneConnectionStatus, PlaneIssue, PlaneSite } from '../../shared/plane/plane-types'
import {
  getMatchingPlaneSites,
  parsePlaneIssueKey,
  parsePlaneIssueUrl
} from '../../shared/plane/plane-issue-url'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export type PlaneReferenceProviderChoice = 'plane' | 'jira' | undefined

export function parseReferenceProviderFlag(raw: string | undefined): PlaneReferenceProviderChoice {
  if (raw === undefined) {
    return undefined
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'plane' || normalized === 'jira') {
    return normalized
  }
  throw new RuntimeClientError('invalid_argument', '--provider must be either "plane" or "jira".')
}

export async function readPlaneSitesSafe(context: HandlerContext): Promise<PlaneSite[]> {
  try {
    const { result } = await context.client.call<PlaneConnectionStatus>('plane.status')
    return result.sites ?? []
  } catch {
    return []
  }
}

export function planeIssueToWorkspaceAttachment(
  issue: PlaneIssue,
  site?: PlaneSite
): WorkspaceAttachment {
  return {
    provider: 'plane',
    type: 'issue',
    number: 0,
    identifier: issue.key,
    planeIdentifier: issue.key,
    title: issue.title,
    url: issue.url,
    ...(site
      ? {
          taskSourceContext: {
            kind: 'task-source',
            provider: 'plane',
            projectId: issue.project.id,
            hostId: 'local',
            providerIdentity: {
              provider: 'plane',
              siteId: site.id,
              baseUrl: site.baseUrl,
              workspaceSlug: site.workspaceSlug,
              projectKey: issue.project.identifier
            },
            accountLabel: site.displayName
          }
        }
      : {})
  }
}

export async function tryResolvePlaneUrlAttachment(
  context: HandlerContext,
  url: string,
  providerChoice: PlaneReferenceProviderChoice,
  explicitSiteId?: string
): Promise<WorkspaceAttachment | null> {
  if (providerChoice === 'jira') {
    return null
  }
  const parsed = parsePlaneIssueUrl(url)
  if (!parsed) {
    return null
  }
  const sites = await readPlaneSitesSafe(context)
  const matchingSites = getMatchingPlaneSites(parsed, sites)
  const selectedSite = explicitSiteId
    ? matchingSites.find((site) => site.id === explicitSiteId)
    : matchingSites[0]

  if (parsed.kind === 'browse' && !selectedSite && providerChoice !== 'plane') {
    return null
  }
  if (!selectedSite) {
    return null
  }
  try {
    const { result: issue } = await context.client.call<PlaneIssue | null>('plane.getIssue', {
      keyOrUrl: url,
      siteId: selectedSite.id
    })
    if (issue && issue.title.trim()) {
      return planeIssueToWorkspaceAttachment(issue, selectedSite)
    }
  } catch {
    // Fall through to URL-only Plane attachment below when the site is configured.
  }
  return parsed.kind === 'browse'
    ? {
        provider: 'plane',
        type: 'issue',
        number: 0,
        identifier: parsed.issueKey,
        planeIdentifier: parsed.issueKey,
        url
      }
    : {
        provider: 'plane',
        type: 'issue',
        number: 0,
        identifier: parsed.issueId,
        planeIdentifier: parsed.issueId,
        url
      }
}

export async function tryResolvePlaneBareKey(
  context: HandlerContext,
  key: string,
  explicitSiteId?: string
): Promise<{ site: PlaneSite; attachment: WorkspaceAttachment } | null> {
  const parsedKey = parsePlaneIssueKey(key)
  if (!parsedKey) {
    return null
  }
  const sites = await readPlaneSitesSafe(context)
  if (sites.length === 0) {
    return null
  }
  const candidates = explicitSiteId ? sites.filter((site) => site.id === explicitSiteId) : sites
  if (candidates.length === 0) {
    return null
  }
  const matches: { site: PlaneSite; attachment: WorkspaceAttachment }[] = []
  for (const site of candidates) {
    try {
      const { result: issue } = await context.client.call<PlaneIssue | null>('plane.getIssue', {
        keyOrUrl: parsedKey.key,
        siteId: site.id
      })
      if (issue && issue.key.toUpperCase() === parsedKey.key && issue.title.trim()) {
        matches.push({ site, attachment: planeIssueToWorkspaceAttachment(issue, site) })
      }
    } catch {
      // Ignore sites that do not host this project key.
    }
  }
  if (matches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Multiple Plane sites contain ${parsedKey.key}. Specify --reference-site <id> from \`orca plane connection\`.`
    )
  }
  return matches[0] ?? null
}

/** Resolves a Plane project-issue UUID URL to its canonical issue key for `reference find`. */
export async function resolvePlaneFindQuery(
  context: HandlerContext,
  rawQuery: string
): Promise<string> {
  const parsed = parsePlaneIssueUrl(rawQuery)
  if (!parsed || parsed.kind !== 'project-issue') {
    return rawQuery
  }
  const sites = await readPlaneSitesSafe(context)
  const site = getMatchingPlaneSites(parsed, sites)[0]
  if (!site) {
    return rawQuery
  }
  try {
    const { result: issue } = await context.client.call<PlaneIssue | null>('plane.getIssue', {
      keyOrUrl: rawQuery,
      siteId: site.id
    })
    return issue?.key ?? rawQuery
  } catch {
    return rawQuery
  }
}
