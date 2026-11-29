import { defineMethod } from '../../../core'
import {
  PlaneConnect,
  PlaneCreateIssue,
  PlaneIssueComment,
  PlaneIssueRef,
  PlaneIssueUpdate,
  PlaneListIssues,
  PlaneProjectMetadata,
  PlaneSelectSite,
  PlaneSiteSelection
} from '../../../../../../shared/rpc-contract/plane/plane-params'

export const PLANE_METHODS = [
  defineMethod({
    name: 'plane.connect',
    permission: 'accounts-admin',
    params: PlaneConnect,
    handler: async (params, { runtime }) =>
      runtime.planeConnect({
        baseUrl: params.baseUrl.trim(),
        workspaceSlug: params.workspaceSlug.trim(),
        apiKey: params.apiKey.trim(),
        displayName: params.displayName?.trim() || undefined
      })
  }),
  defineMethod({
    name: 'plane.disconnect',
    permission: 'accounts-admin',
    params: PlaneSiteSelection,
    handler: async (params, { runtime }) => runtime.planeDisconnect(params?.siteId)
  }),
  defineMethod({
    name: 'plane.selectSite',
    permission: 'accounts-admin',
    params: PlaneSelectSite,
    handler: async (params, { runtime }) => runtime.planeSelectSite(params.siteId.trim())
  }),
  defineMethod({
    name: 'plane.status',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => runtime.planeStatus()
  }),
  defineMethod({
    name: 'plane.testConnection',
    permission: 'workspace',
    params: PlaneSiteSelection,
    handler: async (params, { runtime }) => runtime.planeTestConnection(params?.siteId)
  }),
  defineMethod({
    name: 'plane.listProjects',
    permission: 'workspace',
    params: PlaneSiteSelection,
    handler: async (params, { runtime, signal }) =>
      runtime.planeListProjects(params?.siteId, params?.strict, signal)
  }),
  defineMethod({
    name: 'plane.listStates',
    permission: 'workspace',
    params: PlaneProjectMetadata,
    handler: async (params, { runtime, signal }) =>
      runtime.planeListStates(params.projectIdOrKey.trim(), params.siteId, params.strict, signal)
  }),
  defineMethod({
    name: 'plane.listLabels',
    permission: 'workspace',
    params: PlaneProjectMetadata,
    handler: async (params, { runtime, signal }) =>
      runtime.planeListLabels(params.projectIdOrKey.trim(), params.siteId, params.strict, signal)
  }),
  defineMethod({
    name: 'plane.listMembers',
    permission: 'workspace',
    params: PlaneProjectMetadata,
    handler: async (params, { runtime, signal }) =>
      runtime.planeListMembers(params.projectIdOrKey.trim(), params.siteId, params.strict, signal)
  }),
  defineMethod({
    name: 'plane.listIssues',
    permission: 'workspace',
    params: PlaneListIssues,
    handler: async (params, { runtime, signal }) => runtime.planeListIssues(params, signal)
  }),
  defineMethod({
    name: 'plane.getIssue',
    permission: 'workspace',
    params: PlaneIssueRef,
    handler: async (params, { runtime, signal }) =>
      runtime.planeGetIssue(params.keyOrUrl.trim(), params.siteId, params.strict, signal)
  }),
  defineMethod({
    name: 'plane.issueComments',
    permission: 'workspace',
    params: PlaneIssueRef,
    handler: async (params, { runtime, signal }) =>
      runtime.planeIssueComments(params.keyOrUrl.trim(), params.siteId, params.strict, signal)
  }),
  defineMethod({
    name: 'plane.createIssue',
    permission: 'workspace',
    params: PlaneCreateIssue,
    handler: async (params, { runtime }) =>
      runtime.planeCreateIssue({
        siteId: params.siteId,
        projectIdOrKey: params.projectIdOrKey.trim(),
        title: params.title.trim(),
        description: params.description,
        priority: params.priority,
        stateIdOrName: params.stateIdOrName,
        labels: params.labels
      })
  }),
  defineMethod({
    name: 'plane.updateIssue',
    permission: 'workspace',
    params: PlaneIssueUpdate,
    handler: async (params, { runtime }) =>
      runtime.planeUpdateIssue(params.keyOrUrl.trim(), params.updates, params.siteId)
  }),
  defineMethod({
    name: 'plane.addIssueComment',
    permission: 'workspace',
    params: PlaneIssueComment,
    handler: async (params, { runtime }) =>
      runtime.planeAddIssueComment(params.keyOrUrl.trim(), params.body.trim(), params.siteId)
  })
]
