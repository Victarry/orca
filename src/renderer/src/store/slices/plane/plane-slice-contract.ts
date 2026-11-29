import type {
  PlaneComment,
  PlaneConnectArgs,
  PlaneConnectionStatus,
  PlaneCreateIssueArgs,
  PlaneCreateIssueResult,
  PlaneIssue,
  PlaneIssueUpdate,
  PlaneListIssuesArgs,
  PlaneMutationResult,
  PlaneProject,
  PlaneSite,
  PlaneSiteSelection,
  PlaneState,
  PlaneViewer
} from '../../../../../shared/plane/plane-types'

export type PlaneSlice = {
  planeStatus: PlaneConnectionStatus
  planeStatusChecked: boolean
  planeStatusContextKey: string | null
  checkPlaneConnection: (force?: boolean) => Promise<void>
  connectPlane: (
    args: PlaneConnectArgs
  ) => Promise<{ ok: true; viewer: PlaneViewer; site: PlaneSite } | { ok: false; error: string }>
  disconnectPlane: (siteId?: string) => Promise<void>
  selectPlaneSite: (siteId: PlaneSiteSelection) => Promise<void>
  testPlaneConnection: (
    siteId?: string
  ) => Promise<{ ok: true; viewer: PlaneViewer } | { ok: false; error: string }>
  listPlaneProjects: (siteId?: PlaneSiteSelection) => Promise<PlaneProject[]>
  listPlaneStates: (projectIdOrKey: string, siteId?: string) => Promise<PlaneState[]>
  listPlaneIssues: (args?: PlaneListIssuesArgs) => Promise<PlaneIssue[]>
  getPlaneIssue: (keyOrUrl: string, siteId?: string) => Promise<PlaneIssue | null>
  getPlaneIssueComments: (keyOrUrl: string, siteId?: string) => Promise<PlaneComment[]>
  createPlaneIssue: (args: PlaneCreateIssueArgs) => Promise<PlaneCreateIssueResult>
  updatePlaneIssue: (
    keyOrUrl: string,
    updates: PlaneIssueUpdate,
    siteId?: string
  ) => Promise<PlaneMutationResult>
  addPlaneIssueComment: (
    keyOrUrl: string,
    body: string,
    siteId?: string
  ) => Promise<{ ok: true; id: string; key: string; url: string } | { ok: false; error: string }>
}
