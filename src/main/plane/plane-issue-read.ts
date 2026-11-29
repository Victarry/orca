import {
  getMatchingPlaneSites,
  parsePlaneIssueKey,
  parsePlaneIssueUrl
} from '../../shared/plane/plane-issue-url'
import type {
  PlaneIssue,
  PlaneListIssuesArgs,
  PlaneProject,
  PlaneState
} from '../../shared/plane/plane-types'
import { planeFetchJson, planeFetchPaginated } from './plane-http'
import { getPlaneClients, type PlaneClientForSite } from './plane-api-client'
import { loadPlaneProjectContext, mapPlaneIssue } from './plane-issue-mapping'
import {
  listProjectsForClient,
  planeProjectPath,
  planeWorkspacePath,
  resolvePlaneProjectForClient
} from './plane-project-metadata'

export type ResolvedPlaneIssueTarget = {
  client: PlaneClientForSite
  project: PlaneProject
  issue: PlaneIssue
}

function matchStateFilter(state: PlaneState, filter: string): boolean {
  const needle = filter.trim().toLowerCase()
  return (
    state.id.toLowerCase() === needle ||
    state.name.toLowerCase() === needle ||
    state.group.toLowerCase() === needle
  )
}

function matchSearchQuery(issue: PlaneIssue, search: string): boolean {
  const needle = search.trim().toLowerCase()
  if (!needle) {
    return true
  }
  return (
    issue.key.toLowerCase().includes(needle) ||
    issue.title.toLowerCase().includes(needle) ||
    (issue.description?.toLowerCase().includes(needle) ?? false) ||
    issue.labels.some((label) => label.name.toLowerCase().includes(needle))
  )
}

export async function listPlaneIssues(
  args: PlaneListIssuesArgs = {},
  signal?: AbortSignal
): Promise<PlaneIssue[]> {
  const limit = Math.min(Math.max(1, args.limit ?? 100), 500)
  const clients = await getPlaneClients(args.siteId)
  if (clients.length === 0) {
    if (args.strict) {
      throw new Error('Not connected to Plane.')
    }
    return []
  }

  const allIssues: PlaneIssue[] = []
  for (const client of clients) {
    try {
      const projects = args.projectIdOrKey
        ? [await resolvePlaneProjectForClient(client, args.projectIdOrKey, signal)].filter(
            (project): project is PlaneProject => project !== null
          )
        : await listProjectsForClient(client, signal)

      for (const project of projects) {
        const ctx = await loadPlaneProjectContext(client, project, signal)
        const rawRows = await planeFetchPaginated(
          client.site.baseUrl,
          client.apiKey,
          planeProjectPath(client.site.workspaceSlug, project.id, 'work-items/'),
          { signal, maxItems: Math.max(limit, 200) }
        )
        for (const row of rawRows) {
          const mapped = mapPlaneIssue(row, client, ctx)
          if (!mapped) {
            continue
          }
          if (args.stateIdOrName && !matchStateFilter(mapped.state, args.stateIdOrName)) {
            continue
          }
          if (args.search && !matchSearchQuery(mapped, args.search)) {
            continue
          }
          allIssues.push(mapped)
        }
      }
    } catch (error) {
      if (args.strict) {
        throw error
      }
    }
  }

  allIssues.sort((a, b) => Date.parse(b.updatedAt || '0') - Date.parse(a.updatedAt || '0'))
  return allIssues.slice(0, limit)
}

async function fetchIssueByKeyForClient(
  client: PlaneClientForSite,
  issueKey: string,
  signal?: AbortSignal
): Promise<ResolvedPlaneIssueTarget | null> {
  const parsedKey = parsePlaneIssueKey(issueKey)
  if (!parsedKey) {
    return null
  }
  const project = await resolvePlaneProjectForClient(client, parsedKey.projectIdentifier, signal)
  if (!project) {
    return null
  }
  try {
    const raw = await planeFetchJson<Record<string, unknown>>(
      client.site.baseUrl,
      client.apiKey,
      planeWorkspacePath(
        client.site.workspaceSlug,
        `work-items/${encodeURIComponent(parsedKey.key)}/`
      ),
      { query: { expand: 'state,labels,assignees' }, signal }
    )
    if (!raw || raw.sequence_id !== parsedKey.sequenceId) {
      return null
    }
    const ctx = await loadPlaneProjectContext(client, project, signal)
    const issue = mapPlaneIssue(raw, client, ctx)
    return issue ? { client, project, issue } : null
  } catch {
    return null
  }
}

export async function resolvePlaneIssueTarget(
  keyOrUrl: string,
  siteId?: string,
  signal?: AbortSignal
): Promise<ResolvedPlaneIssueTarget | null> {
  const trimmed = keyOrUrl.trim()
  if (!trimmed) {
    return null
  }
  const parsedUrl = parsePlaneIssueUrl(trimmed)
  const allClients = await getPlaneClients(siteId ?? 'all')
  if (allClients.length === 0) {
    return null
  }

  if (parsedUrl) {
    const matchingSites = getMatchingPlaneSites(
      parsedUrl,
      allClients.map((entry) => entry.site)
    )
    const clients =
      matchingSites.length > 0
        ? allClients.filter((entry) => matchingSites.some((site) => site.id === entry.site.id))
        : siteId
          ? allClients
          : []
    for (const client of clients) {
      if (parsedUrl.kind === 'project-issue') {
        const project = await resolvePlaneProjectForClient(client, parsedUrl.projectId, signal)
        if (!project) {
          continue
        }
        try {
          const raw = await planeFetchJson<Record<string, unknown>>(
            client.site.baseUrl,
            client.apiKey,
            planeProjectPath(
              client.site.workspaceSlug,
              project.id,
              `work-items/${encodeURIComponent(parsedUrl.issueId)}/`
            ),
            { query: { expand: 'state,labels,assignees' }, signal }
          )
          const ctx = await loadPlaneProjectContext(client, project, signal)
          const issue = raw ? mapPlaneIssue(raw, client, ctx) : null
          if (issue) {
            return { client, project, issue }
          }
        } catch {
          // Try next matching client.
        }
      } else {
        const resolved = await fetchIssueByKeyForClient(client, parsedUrl.issueKey, signal)
        if (resolved) {
          return resolved
        }
      }
    }
    return null
  }

  const parsedKey = parsePlaneIssueKey(trimmed)
  if (!parsedKey) {
    return null
  }
  const preferredClients = siteId ? await getPlaneClients(siteId) : await getPlaneClients()
  const candidates = siteId
    ? preferredClients
    : [
        ...preferredClients,
        ...allClients.filter(
          (entry) => !preferredClients.some((pref) => pref.site.id === entry.site.id)
        )
      ]
  for (const client of candidates) {
    const resolved = await fetchIssueByKeyForClient(client, parsedKey.key, signal)
    if (resolved) {
      return resolved
    }
  }
  return null
}

export async function getPlaneIssue(
  keyOrUrl: string,
  siteId?: string,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneIssue | null> {
  try {
    const resolved = await resolvePlaneIssueTarget(keyOrUrl, siteId, signal)
    if (!resolved && strict) {
      throw new Error(`Plane issue not found: ${keyOrUrl}`)
    }
    return resolved?.issue ?? null
  } catch (error) {
    if (strict) {
      throw error
    }
    return null
  }
}
