import { stripPlaneHtml } from '../../shared/plane/plane-html'
import {
  buildPlaneIssueBrowseUrl,
  buildPlaneProjectIssueUrl
} from '../../shared/plane/plane-issue-url'
import {
  PLANE_PRIORITIES,
  type PlaneIssue,
  type PlaneLabel,
  type PlanePriority,
  type PlaneProject,
  type PlaneState,
  type PlaneUser
} from '../../shared/plane/plane-types'
import type { PlaneClientForSite } from './plane-api-client'
import {
  listLabelsForProject,
  listMembersForProject,
  listStatesForProject,
  mapPlaneLabel,
  mapPlaneState,
  mapPlaneUser
} from './plane-project-metadata'

export type PlaneProjectLookupContext = {
  project: PlaneProject
  states: PlaneState[]
  labels: PlaneLabel[]
  members: PlaneUser[]
}

export function normalizePlanePriority(value: unknown): PlanePriority {
  const lower = typeof value === 'string' ? value.toLowerCase() : 'none'
  return PLANE_PRIORITIES.includes(lower as PlanePriority) ? (lower as PlanePriority) : 'none'
}

export async function loadPlaneProjectContext(
  client: PlaneClientForSite,
  project: PlaneProject,
  signal?: AbortSignal
): Promise<PlaneProjectLookupContext> {
  const [states, labels, members] = await Promise.all([
    listStatesForProject(client, project.id, signal),
    listLabelsForProject(client, project.id, signal),
    listMembersForProject(client, project.id, signal)
  ])
  return { project, states, labels, members }
}

function resolveStateField(rawState: unknown, states: readonly PlaneState[]): PlaneState {
  if (rawState && typeof rawState === 'object') {
    return mapPlaneState(rawState as Record<string, unknown>)
  }
  const stateId = typeof rawState === 'string' ? rawState : ''
  return (
    states.find((state) => state.id === stateId) ?? {
      id: stateId,
      name: 'Unknown',
      group: 'unstarted'
    }
  )
}

function resolveLabelsField(rawLabels: unknown, labels: readonly PlaneLabel[]): PlaneLabel[] {
  if (!Array.isArray(rawLabels)) {
    return []
  }
  const byId = new Map(labels.map((label) => [label.id, label]))
  const resolved: PlaneLabel[] = []
  for (const entry of rawLabels) {
    if (entry && typeof entry === 'object') {
      const mapped = mapPlaneLabel(entry as Record<string, unknown>)
      if (mapped.id || mapped.name) {
        resolved.push(mapped)
      }
    } else if (typeof entry === 'string') {
      const matched = byId.get(entry)
      if (matched) {
        resolved.push(matched)
      }
    }
  }
  return resolved
}

function resolveAssigneesField(rawAssignees: unknown, members: readonly PlaneUser[]): PlaneUser[] {
  if (!Array.isArray(rawAssignees)) {
    return []
  }
  const byId = new Map(members.map((member) => [member.id, member]))
  const resolved: PlaneUser[] = []
  for (const entry of rawAssignees) {
    if (entry && typeof entry === 'object') {
      resolved.push(mapPlaneUser(entry as Record<string, unknown>))
    } else if (typeof entry === 'string') {
      resolved.push(byId.get(entry) ?? { id: entry, displayName: entry })
    }
  }
  return resolved
}

export function mapPlaneIssue(
  raw: Record<string, unknown>,
  client: PlaneClientForSite,
  ctx: PlaneProjectLookupContext
): PlaneIssue | null {
  const id = typeof raw.id === 'string' ? raw.id : ''
  const sequenceId = typeof raw.sequence_id === 'number' ? raw.sequence_id : 0
  const title = typeof raw.name === 'string' ? raw.name : ''
  if (!id || !Number.isSafeInteger(sequenceId) || sequenceId <= 0 || !title) {
    return null
  }
  const key = `${ctx.project.identifier}-${sequenceId}`
  const descriptionHtml =
    typeof raw.description_html === 'string' ? raw.description_html : undefined
  const descriptionStripped =
    typeof raw.description_stripped === 'string' && raw.description_stripped.trim()
      ? raw.description_stripped.trim()
      : stripPlaneHtml(descriptionHtml)
  return {
    id,
    sequenceId,
    key,
    siteId: client.site.id,
    siteName: client.site.displayName,
    workspaceSlug: client.site.workspaceSlug,
    title,
    ...(descriptionStripped ? { description: descriptionStripped } : {}),
    ...(descriptionHtml ? { descriptionHtml } : {}),
    url: buildPlaneIssueBrowseUrl(client.site.baseUrl, client.site.workspaceSlug, key),
    projectUrl: buildPlaneProjectIssueUrl(
      client.site.baseUrl,
      client.site.workspaceSlug,
      ctx.project.id,
      id
    ),
    project: ctx.project,
    state: resolveStateField(raw.state, ctx.states),
    priority: normalizePlanePriority(raw.priority),
    labels: resolveLabelsField(raw.labels, ctx.labels),
    assignees: resolveAssigneesField(raw.assignees, ctx.members),
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : '',
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : '',
    completedAt: typeof raw.completed_at === 'string' ? raw.completed_at : null
  }
}
