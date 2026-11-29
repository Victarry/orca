import type {
  PlaneConnectArgs,
  PlaneCreateIssueArgs,
  PlaneIssueUpdate,
  PlaneListIssuesArgs,
  PlaneSiteSelection
} from '../../../../shared/plane/plane-types'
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
} from '../../../plane/plane-api-client'

export class RuntimePlaneCommands {
  async planeConnect(args: PlaneConnectArgs): ReturnType<typeof connectPlane> {
    return connectPlane(args)
  }

  async planeDisconnect(siteId?: string): Promise<{ ok: true }> {
    await disconnectPlane(siteId)
    return { ok: true }
  }

  async planeSelectSite(siteId: PlaneSiteSelection): ReturnType<typeof selectPlaneSite> {
    return selectPlaneSite(siteId)
  }

  async planeStatus(): ReturnType<typeof getPlaneStatus> {
    return getPlaneStatus()
  }

  async planeTestConnection(siteId?: string): ReturnType<typeof testPlaneConnection> {
    return testPlaneConnection(siteId)
  }

  async planeListProjects(
    siteId?: PlaneSiteSelection,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof listPlaneProjects> {
    return listPlaneProjects(siteId, strict, signal)
  }

  async planeListStates(
    projectIdOrKey: string,
    siteId?: string,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof listPlaneStates> {
    return listPlaneStates(projectIdOrKey, siteId, strict, signal)
  }

  async planeListLabels(
    projectIdOrKey: string,
    siteId?: string,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof listPlaneLabels> {
    return listPlaneLabels(projectIdOrKey, siteId, strict, signal)
  }

  async planeListMembers(
    projectIdOrKey: string,
    siteId?: string,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof listPlaneMembers> {
    return listPlaneMembers(projectIdOrKey, siteId, strict, signal)
  }

  async planeListIssues(
    args?: PlaneListIssuesArgs,
    signal?: AbortSignal
  ): ReturnType<typeof listPlaneIssues> {
    return listPlaneIssues(args, signal)
  }

  async planeGetIssue(
    keyOrUrl: string,
    siteId?: string,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof getPlaneIssue> {
    return getPlaneIssue(keyOrUrl, siteId, strict, signal)
  }

  async planeIssueComments(
    keyOrUrl: string,
    siteId?: string,
    strict = false,
    signal?: AbortSignal
  ): ReturnType<typeof getPlaneIssueComments> {
    return getPlaneIssueComments(keyOrUrl, siteId, strict, signal)
  }

  async planeCreateIssue(args: PlaneCreateIssueArgs): ReturnType<typeof createPlaneIssue> {
    return createPlaneIssue(args)
  }

  async planeUpdateIssue(
    keyOrUrl: string,
    updates: PlaneIssueUpdate,
    siteId?: string
  ): ReturnType<typeof updatePlaneIssue> {
    return updatePlaneIssue(keyOrUrl, updates, siteId)
  }

  async planeAddIssueComment(
    keyOrUrl: string,
    body: string,
    siteId?: string
  ): ReturnType<typeof addPlaneIssueComment> {
    return addPlaneIssueComment(keyOrUrl, body, siteId)
  }
}
