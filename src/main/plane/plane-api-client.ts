import {
  normalizePlaneBaseUrl,
  normalizePlaneWorkspaceSlug
} from '../../shared/plane/plane-issue-url'
import { taskProviderFailure } from '../../shared/work-items/task-provider-failure'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import type {
  PlaneConnectArgs,
  PlaneConnectionStatus,
  PlaneSite,
  PlaneSiteSelection,
  PlaneViewer
} from '../../shared/plane/plane-types'
import { planeFetchJson } from './plane-http'
import { clearPlaneMetadataCache, mapPlaneUser, planeWorkspacePath } from './plane-project-metadata'
import {
  defaultPlaneSiteDisplayName,
  deletePlaneToken,
  getPlaneCredentialError,
  getPlaneSiteFile,
  getPlaneSiteId,
  getPlaneSiteTokenProtection,
  hasStoredPlaneToken,
  inPlaneSiteRegistryOrder,
  readPlaneToken,
  savePlaneToken,
  siteToPlaneViewer,
  writePlaneSiteFile
} from './plane-site-store'

export type PlaneClientForSite = {
  site: PlaneSite
  apiKey: string
}

function toViewer(raw: Record<string, unknown>): PlaneViewer {
  const user = mapPlaneUser(raw)
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email ?? null,
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {})
  }
}

async function readClients(selection?: PlaneSiteSelection | null): Promise<PlaneClientForSite[]> {
  const file = await getPlaneSiteFile()
  const selected = selection ?? file.selectedSiteId ?? file.activeSiteId
  const isAll = selected === 'all'
  const sites = isAll
    ? file.sites
    : file.sites.filter((site) => site.id === (selected ?? file.activeSiteId))

  const clients = await Promise.all(
    sites.map(async (site) => {
      let apiKey: string | null
      try {
        apiKey = await readPlaneToken(site.id)
      } catch (error) {
        if (isAll && error instanceof CredentialDecryptionError) {
          return []
        }
        throw error
      }
      return apiKey ? [{ site, apiKey }] : []
    })
  )
  return clients.flat()
}

export async function getPlaneClients(
  selection?: PlaneSiteSelection | null
): Promise<PlaneClientForSite[]> {
  return inPlaneSiteRegistryOrder(() => readClients(selection))
}

export async function getPlaneStatus(): Promise<PlaneConnectionStatus> {
  const file = await getPlaneSiteFile()
  const presence = await Promise.all(file.sites.map((site) => hasStoredPlaneToken(site.id)))
  const sites = file.sites.filter((_, index) => presence[index])
  const activeSite = sites.find((site) => site.id === file.activeSiteId) ?? sites[0] ?? null
  const credentialError = (
    await Promise.all(sites.map((site) => getPlaneCredentialError(site.id)))
  ).find((message) => message !== undefined)
  let credentialProtection: 'plaintext' | null = null
  for (const site of sites) {
    if ((await getPlaneSiteTokenProtection(site.id)) === 'plaintext') {
      credentialProtection = 'plaintext'
      break
    }
  }
  return {
    connected: sites.length > 0,
    viewer: siteToPlaneViewer(activeSite),
    sites,
    activeSiteId: activeSite?.id ?? null,
    selectedSiteId: file.selectedSiteId ?? activeSite?.id ?? null,
    ...(credentialError ? { credentialError } : {}),
    credentialProtection
  }
}

export async function connectPlane(
  args: PlaneConnectArgs
): Promise<{ ok: true; viewer: PlaneViewer; site: PlaneSite } | { ok: false; error: string }> {
  let baseUrl: string
  try {
    baseUrl = normalizePlaneBaseUrl(args.baseUrl)
  } catch (error) {
    return taskProviderFailure(
      'plane.invalidBaseUrl',
      error instanceof Error ? error.message : 'Enter a valid Plane base URL.'
    )
  }

  let workspaceSlug: string
  try {
    workspaceSlug = normalizePlaneWorkspaceSlug(args.workspaceSlug)
  } catch (error) {
    return taskProviderFailure(
      'plane.invalidWorkspaceSlug',
      error instanceof Error ? error.message : 'Enter a valid Plane workspace slug.'
    )
  }

  const apiKey = args.apiKey.trim()
  if (!apiKey || /\s/.test(apiKey)) {
    return taskProviderFailure('plane.apiKeyRequired', 'A valid Plane API key is required.')
  }

  try {
    const me = await planeFetchJson<Record<string, unknown>>(baseUrl, apiKey, '/api/v1/users/me/')
    const viewer = toViewer(me ?? {})
    if (!viewer.id) {
      return taskProviderFailure('plane.connectionFailed', 'Plane did not return a user identity.')
    }
    await planeFetchJson<unknown>(baseUrl, apiKey, planeWorkspacePath(workspaceSlug, 'projects/'), {
      query: { per_page: 1 }
    })

    const id = getPlaneSiteId(baseUrl, workspaceSlug, viewer.id)
    const displayName =
      args.displayName?.trim() || defaultPlaneSiteDisplayName(baseUrl, workspaceSlug)
    const site: PlaneSite = {
      id,
      baseUrl,
      workspaceSlug,
      displayName,
      viewerId: viewer.id,
      viewerDisplayName: viewer.displayName,
      viewerEmail: viewer.email
    }

    await inPlaneSiteRegistryOrder(async () => {
      clearPlaneMetadataCache(id)
      await savePlaneToken(id, apiKey)
      const file = await getPlaneSiteFile()
      await writePlaneSiteFile({
        version: 1,
        activeSiteId: id,
        selectedSiteId: id,
        sites: [site, ...file.sites.filter((entry) => entry.id !== id)]
      })
    })
    return { ok: true, viewer, site }
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.connectionFailed', 'Connection to Plane failed.')
  }
}

export async function disconnectPlane(siteId?: string): Promise<void> {
  await inPlaneSiteRegistryOrder(async () => {
    const file = await getPlaneSiteFile()
    const ids = siteId ? [siteId] : file.sites.map((site) => site.id)
    for (const id of ids) {
      await deletePlaneToken(id)
      clearPlaneMetadataCache(id)
    }
    await writePlaneSiteFile({
      version: 1,
      activeSiteId: file.activeSiteId,
      selectedSiteId: file.selectedSiteId,
      sites: file.sites.filter((site) => !ids.includes(site.id))
    })
  })
}

export async function selectPlaneSite(siteId: PlaneSiteSelection): Promise<PlaneConnectionStatus> {
  return inPlaneSiteRegistryOrder(async () => {
    const file = await getPlaneSiteFile()
    if (siteId !== 'all' && !file.sites.some((site) => site.id === siteId)) {
      return getPlaneStatus()
    }
    await writePlaneSiteFile({
      ...file,
      activeSiteId: siteId === 'all' ? file.activeSiteId : siteId,
      selectedSiteId: siteId
    })
    return getPlaneStatus()
  })
}

export async function testPlaneConnection(
  siteId?: string
): Promise<{ ok: true; viewer: PlaneViewer } | { ok: false; error: string }> {
  let client: PlaneClientForSite | undefined
  try {
    client = (await getPlaneClients(siteId))[0]
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.connectionFailed', 'Connection to Plane failed.')
  }
  if (!client) {
    return taskProviderFailure('plane.notConnected', 'Not connected to Plane.')
  }
  try {
    const me = await planeFetchJson<Record<string, unknown>>(
      client.site.baseUrl,
      client.apiKey,
      '/api/v1/users/me/'
    )
    const viewer = toViewer(me ?? {})
    await planeFetchJson<unknown>(
      client.site.baseUrl,
      client.apiKey,
      planeWorkspacePath(client.site.workspaceSlug, 'projects/'),
      { query: { per_page: 1 } }
    )
    return { ok: true, viewer }
  } catch (error) {
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('plane.connectionFailed', 'Connection to Plane failed.')
  }
}

export {
  clearPlaneMetadataCache,
  listPlaneLabels,
  listPlaneMembers,
  listPlaneProjects,
  listPlaneStates
} from './plane-project-metadata'
export { getPlaneIssue, listPlaneIssues } from './plane-issue-read'
export { getPlaneIssueComments } from './plane-issue-comments'
export { addPlaneIssueComment, createPlaneIssue, updatePlaneIssue } from './plane-issue-mutations'
