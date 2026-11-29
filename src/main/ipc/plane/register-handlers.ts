import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { taskProviderFailure } from '../../../shared/work-items/task-provider-failure'
import type {
  PlaneConnectArgs,
  PlaneCreateIssueArgs,
  PlaneIssueUpdate,
  PlaneListIssuesArgs,
  PlaneSiteSelection
} from '../../../shared/plane/plane-types'
import {
  addPlaneIssueComment,
  connectPlane,
  createPlaneIssue,
  disconnectPlane,
  getPlaneIssue,
  getPlaneIssueComments,
  getPlaneStatus,
  listPlaneIssues,
  listPlaneLabels,
  listPlaneMembers,
  listPlaneProjects,
  listPlaneStates,
  selectPlaneSite,
  testPlaneConnection,
  updatePlaneIssue
} from '../../plane/plane-api-client'
import { _resetPreflightCache } from '../../preflight/agent-detection'

function normalizeSiteId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeSiteSelection(value: unknown): PlaneSiteSelection | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function registerPlaneHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('plane:connect', async (_event, args: PlaneConnectArgs) => {
    if (
      typeof args?.baseUrl !== 'string' ||
      typeof args?.workspaceSlug !== 'string' ||
      typeof args?.apiKey !== 'string'
    ) {
      return taskProviderFailure(
        'plane.credentialsRequired',
        'Base URL, workspace slug, and API key are required.'
      )
    }
    const result = await connectPlane({
      baseUrl: args.baseUrl,
      workspaceSlug: args.workspaceSlug,
      apiKey: args.apiKey,
      displayName: typeof args.displayName === 'string' ? args.displayName : undefined
    })
    if (result.ok) {
      _resetPreflightCache()
    }
    return result
  })

  ipc.handle('plane:disconnect', async (_event, args?: { siteId?: string }) => {
    await disconnectPlane(normalizeSiteId(args?.siteId))
    _resetPreflightCache()
  })

  ipc.handle('plane:selectSite', async (_event, args: { siteId: PlaneSiteSelection }) => {
    const siteId = normalizeSiteSelection(args?.siteId)
    if (!siteId) {
      return getPlaneStatus()
    }
    return selectPlaneSite(siteId)
  })

  ipc.handle('plane:status', () => getPlaneStatus())

  ipc.handle('plane:testConnection', async (_event, args?: { siteId?: string }) => {
    return testPlaneConnection(normalizeSiteId(args?.siteId))
  })

  ipc.handle('plane:listProjects', async (_event, args?: { siteId?: PlaneSiteSelection }) => {
    return listPlaneProjects(normalizeSiteSelection(args?.siteId))
  })

  ipc.handle(
    'plane:listStates',
    async (_event, args: { projectIdOrKey: string; siteId?: string }) => {
      if (typeof args?.projectIdOrKey !== 'string' || !args.projectIdOrKey.trim()) {
        return []
      }
      return listPlaneStates(args.projectIdOrKey.trim(), normalizeSiteId(args.siteId))
    }
  )

  ipc.handle(
    'plane:listLabels',
    async (_event, args: { projectIdOrKey: string; siteId?: string }) => {
      if (typeof args?.projectIdOrKey !== 'string' || !args.projectIdOrKey.trim()) {
        return []
      }
      return listPlaneLabels(args.projectIdOrKey.trim(), normalizeSiteId(args.siteId))
    }
  )

  ipc.handle(
    'plane:listMembers',
    async (_event, args: { projectIdOrKey: string; siteId?: string }) => {
      if (typeof args?.projectIdOrKey !== 'string' || !args.projectIdOrKey.trim()) {
        return []
      }
      return listPlaneMembers(args.projectIdOrKey.trim(), normalizeSiteId(args.siteId))
    }
  )

  ipc.handle('plane:listIssues', async (_event, args?: PlaneListIssuesArgs) => {
    return listPlaneIssues({
      siteId: normalizeSiteSelection(args?.siteId),
      projectIdOrKey:
        typeof args?.projectIdOrKey === 'string' && args.projectIdOrKey.trim()
          ? args.projectIdOrKey.trim()
          : undefined,
      stateIdOrName:
        typeof args?.stateIdOrName === 'string' && args.stateIdOrName.trim()
          ? args.stateIdOrName.trim()
          : undefined,
      search: typeof args?.search === 'string' ? args.search : undefined,
      limit: typeof args?.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined
    })
  })

  ipc.handle('plane:getIssue', async (_event, args: { keyOrUrl: string; siteId?: string }) => {
    if (typeof args?.keyOrUrl !== 'string' || !args.keyOrUrl.trim()) {
      return null
    }
    return getPlaneIssue(args.keyOrUrl.trim(), normalizeSiteId(args.siteId))
  })

  ipc.handle(
    'plane:issueComments',
    async (_event, args: { keyOrUrl: string; siteId?: string }) => {
      if (typeof args?.keyOrUrl !== 'string' || !args.keyOrUrl.trim()) {
        return []
      }
      return getPlaneIssueComments(args.keyOrUrl.trim(), normalizeSiteId(args.siteId))
    }
  )

  ipc.handle('plane:createIssue', async (_event, args: PlaneCreateIssueArgs) => {
    if (typeof args?.projectIdOrKey !== 'string' || !args.projectIdOrKey.trim()) {
      return taskProviderFailure('plane.projectRequired', 'Project is required.')
    }
    if (typeof args?.title !== 'string' || !args.title.trim()) {
      return taskProviderFailure('plane.titleRequired', 'Title is required.')
    }
    return createPlaneIssue({
      siteId: normalizeSiteId(args.siteId),
      projectIdOrKey: args.projectIdOrKey.trim(),
      title: args.title.trim(),
      description: typeof args.description === 'string' ? args.description : undefined,
      priority: args.priority,
      stateIdOrName:
        typeof args.stateIdOrName === 'string' && args.stateIdOrName.trim()
          ? args.stateIdOrName.trim()
          : undefined,
      labels: Array.isArray(args.labels)
        ? args.labels.filter((entry): entry is string => typeof entry === 'string')
        : undefined
    })
  })

  ipc.handle(
    'plane:updateIssue',
    async (_event, args: { keyOrUrl: string; updates: PlaneIssueUpdate; siteId?: string }) => {
      if (typeof args?.keyOrUrl !== 'string' || !args.keyOrUrl.trim()) {
        return taskProviderFailure('plane.issueKeyRequired', 'Issue key or URL is required.')
      }
      if (!args?.updates || typeof args.updates !== 'object') {
        return taskProviderFailure('plane.updatesRequired', 'Updates object is required.')
      }
      return updatePlaneIssue(args.keyOrUrl.trim(), args.updates, normalizeSiteId(args.siteId))
    }
  )

  ipc.handle(
    'plane:addIssueComment',
    async (_event, args: { keyOrUrl: string; body: string; siteId?: string }) => {
      if (typeof args?.keyOrUrl !== 'string' || !args.keyOrUrl.trim()) {
        return taskProviderFailure('plane.issueKeyRequired', 'Issue key or URL is required.')
      }
      if (typeof args?.body !== 'string' || !args.body.trim()) {
        return taskProviderFailure('plane.commentBodyRequired', 'Comment body is required.')
      }
      return addPlaneIssueComment(
        args.keyOrUrl.trim(),
        args.body.trim(),
        normalizeSiteId(args.siteId)
      )
    }
  )
}
