import type {
  PlaneLabel,
  PlaneProject,
  PlaneSite,
  PlaneSiteSelection,
  PlaneState,
  PlaneStateGroup,
  PlaneUser
} from '../../shared/plane/plane-types'
import { planeFetchPaginated } from './plane-http'
import { getPlaneClients, type PlaneClientForSite } from './plane-api-client'

const METADATA_TTL_MS = 60_000

type TimedEntry<T> = { value: T; expiresAt: number }

const projectsCache = new Map<string, TimedEntry<PlaneProject[]>>()
const statesCache = new Map<string, TimedEntry<PlaneState[]>>()
const labelsCache = new Map<string, TimedEntry<PlaneLabel[]>>()
const membersCache = new Map<string, TimedEntry<PlaneUser[]>>()

export function clearPlaneMetadataCache(siteId?: string): void {
  if (!siteId) {
    projectsCache.clear()
    statesCache.clear()
    labelsCache.clear()
    membersCache.clear()
    return
  }
  projectsCache.delete(siteId)
  const prefix = `${siteId}:`
  for (const map of [statesCache, labelsCache, membersCache]) {
    for (const key of map.keys()) {
      if (key.startsWith(prefix)) {
        map.delete(key)
      }
    }
  }
}

export function planeWorkspacePath(workspaceSlug: string, suffix = ''): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceSlug)}/${suffix}`
}

export function planeProjectPath(workspaceSlug: string, projectId: string, suffix = ''): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}/${suffix}`
}

export function mapPlaneUser(raw: Record<string, unknown>): PlaneUser {
  const id = typeof raw.id === 'string' ? raw.id : ''
  const first = typeof raw.first_name === 'string' ? raw.first_name.trim() : ''
  const last = typeof raw.last_name === 'string' ? raw.last_name.trim() : ''
  const fullName = [first, last].filter(Boolean).join(' ')
  const displayName =
    (typeof raw.display_name === 'string' && raw.display_name.trim()) ||
    fullName ||
    (typeof raw.email === 'string' && raw.email.trim()) ||
    id ||
    'Plane user'
  const email = typeof raw.email === 'string' && raw.email.trim() ? raw.email.trim() : null
  const avatarUrl =
    typeof raw.avatar_url === 'string' && raw.avatar_url.trim() ? raw.avatar_url.trim() : undefined
  return { id, displayName, email, ...(avatarUrl ? { avatarUrl } : {}) }
}

export function mapPlaneState(raw: Record<string, unknown>): PlaneState {
  const rawGroup = typeof raw.group === 'string' ? raw.group.toLowerCase() : 'unstarted'
  const group: PlaneStateGroup =
    rawGroup === 'backlog' ||
    rawGroup === 'unstarted' ||
    rawGroup === 'started' ||
    rawGroup === 'completed' ||
    rawGroup === 'cancelled'
      ? rawGroup
      : 'unstarted'
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Unknown',
    group,
    ...(typeof raw.color === 'string' && raw.color.trim() ? { color: raw.color.trim() } : {}),
    ...(typeof raw.sequence === 'number' && Number.isFinite(raw.sequence)
      ? { sequence: raw.sequence }
      : {}),
    ...(typeof raw.default === 'boolean' ? { default: raw.default } : {})
  }
}

export function mapPlaneLabel(raw: Record<string, unknown>): PlaneLabel {
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    ...(typeof raw.color === 'string' && raw.color.trim() ? { color: raw.color.trim() } : {})
  }
}

function mapPlaneProject(raw: Record<string, unknown>, site: PlaneSite): PlaneProject | null {
  const id = typeof raw.id === 'string' ? raw.id : ''
  const identifier = typeof raw.identifier === 'string' ? raw.identifier.trim().toUpperCase() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!id || !identifier || !name) {
    return null
  }
  return {
    id,
    identifier,
    name,
    ...(typeof raw.description === 'string' && raw.description.trim()
      ? { description: raw.description.trim() }
      : {}),
    siteId: site.id,
    siteName: site.displayName,
    workspaceSlug: site.workspaceSlug
  }
}

export async function listProjectsForClient(
  client: PlaneClientForSite,
  signal?: AbortSignal
): Promise<PlaneProject[]> {
  const cached = projectsCache.get(client.site.id)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const rows = await planeFetchPaginated(
    client.site.baseUrl,
    client.apiKey,
    planeWorkspacePath(client.site.workspaceSlug, 'projects/'),
    { signal, maxItems: 500 }
  )
  const projects = rows
    .map((row) => mapPlaneProject(row, client.site))
    .filter((project): project is PlaneProject => project !== null)
  projectsCache.set(client.site.id, { value: projects, expiresAt: Date.now() + METADATA_TTL_MS })
  return projects
}

export async function listStatesForProject(
  client: PlaneClientForSite,
  projectId: string,
  signal?: AbortSignal
): Promise<PlaneState[]> {
  const cacheKey = `${client.site.id}:${projectId}`
  const cached = statesCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const rows = await planeFetchPaginated(
    client.site.baseUrl,
    client.apiKey,
    planeProjectPath(client.site.workspaceSlug, projectId, 'states/'),
    { signal, maxItems: 200 }
  )
  const states = rows.map(mapPlaneState).filter((state) => Boolean(state.id))
  statesCache.set(cacheKey, { value: states, expiresAt: Date.now() + METADATA_TTL_MS })
  return states
}

export async function listLabelsForProject(
  client: PlaneClientForSite,
  projectId: string,
  signal?: AbortSignal
): Promise<PlaneLabel[]> {
  const cacheKey = `${client.site.id}:${projectId}`
  const cached = labelsCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const rows = await planeFetchPaginated(
    client.site.baseUrl,
    client.apiKey,
    planeProjectPath(client.site.workspaceSlug, projectId, 'labels/'),
    { signal, maxItems: 300 }
  )
  const labels = rows.map(mapPlaneLabel).filter((label) => Boolean(label.id))
  labelsCache.set(cacheKey, { value: labels, expiresAt: Date.now() + METADATA_TTL_MS })
  return labels
}

export async function listMembersForProject(
  client: PlaneClientForSite,
  projectId: string,
  signal?: AbortSignal
): Promise<PlaneUser[]> {
  const cacheKey = `${client.site.id}:${projectId}`
  const cached = membersCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  try {
    const rows = await planeFetchPaginated(
      client.site.baseUrl,
      client.apiKey,
      planeProjectPath(client.site.workspaceSlug, projectId, 'members/'),
      { signal, maxItems: 300 }
    )
    const members = rows.map(mapPlaneUser).filter((user) => Boolean(user.id))
    membersCache.set(cacheKey, { value: members, expiresAt: Date.now() + METADATA_TTL_MS })
    return members
  } catch {
    return []
  }
}

export async function resolvePlaneProjectForClient(
  client: PlaneClientForSite,
  projectIdOrKey: string,
  signal?: AbortSignal
): Promise<PlaneProject | null> {
  const query = projectIdOrKey.trim().toLowerCase()
  if (!query) {
    return null
  }
  const projects = await listProjectsForClient(client, signal)
  return (
    projects.find(
      (project) =>
        project.id.toLowerCase() === query ||
        project.identifier.toLowerCase() === query ||
        project.name.toLowerCase() === query
    ) ?? null
  )
}

export async function listPlaneProjects(
  siteId?: PlaneSiteSelection,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneProject[]> {
  const clients = await getPlaneClients(siteId)
  if (clients.length === 0) {
    if (strict) {
      throw new Error('Not connected to Plane.')
    }
    return []
  }
  const results = await Promise.all(
    clients.map(async (client) => {
      try {
        return await listProjectsForClient(client, signal)
      } catch (error) {
        if (strict) {
          throw error
        }
        return []
      }
    })
  )
  return results.flat()
}

async function resolveProjectOrEmpty<T>(
  projectIdOrKey: string,
  siteId: string | undefined,
  strict: boolean,
  signal: AbortSignal | undefined,
  load: (client: PlaneClientForSite, projectId: string) => Promise<T[]>
): Promise<T[]> {
  const client = (await getPlaneClients(siteId))[0]
  if (!client) {
    if (strict) {
      throw new Error('Not connected to Plane.')
    }
    return []
  }
  const project = await resolvePlaneProjectForClient(client, projectIdOrKey, signal)
  if (!project) {
    if (strict) {
      throw new Error(`Plane project not found: ${projectIdOrKey}`)
    }
    return []
  }
  return load(client, project.id)
}

export function listPlaneStates(
  projectIdOrKey: string,
  siteId?: string,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneState[]> {
  return resolveProjectOrEmpty(projectIdOrKey, siteId, strict, signal, (client, projectId) =>
    listStatesForProject(client, projectId, signal)
  )
}

export function listPlaneLabels(
  projectIdOrKey: string,
  siteId?: string,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneLabel[]> {
  return resolveProjectOrEmpty(projectIdOrKey, siteId, strict, signal, (client, projectId) =>
    listLabelsForProject(client, projectId, signal)
  )
}

export function listPlaneMembers(
  projectIdOrKey: string,
  siteId?: string,
  strict = false,
  signal?: AbortSignal
): Promise<PlaneUser[]> {
  return resolveProjectOrEmpty(projectIdOrKey, siteId, strict, signal, (client, projectId) =>
    listMembersForProject(client, projectId, signal)
  )
}
