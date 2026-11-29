import type {
  PlaneComment,
  PlaneConnectArgs,
  PlaneConnectionStatus,
  PlaneCreateIssueArgs,
  PlaneCreateIssueResult,
  PlaneIssue,
  PlaneIssueUpdate,
  PlaneLabel,
  PlaneListIssuesArgs,
  PlaneMutationResult,
  PlaneProject,
  PlaneSite,
  PlaneSiteSelection,
  PlaneState,
  PlaneUser,
  PlaneViewer
} from '../../../shared/plane/plane-types'

export type PlaneApi = {
  connect: (
    args: PlaneConnectArgs
  ) => Promise<{ ok: true; viewer: PlaneViewer; site: PlaneSite } | { ok: false; error: string }>
  disconnect: (args?: { siteId?: string }) => Promise<void>
  selectSite: (args: { siteId: PlaneSiteSelection }) => Promise<PlaneConnectionStatus>
  status: () => Promise<PlaneConnectionStatus>
  testConnection: (args?: {
    siteId?: string
  }) => Promise<{ ok: true; viewer: PlaneViewer } | { ok: false; error: string }>
  listProjects: (args?: { siteId?: PlaneSiteSelection }) => Promise<PlaneProject[]>
  listStates: (args: { projectIdOrKey: string; siteId?: string }) => Promise<PlaneState[]>
  listLabels: (args: { projectIdOrKey: string; siteId?: string }) => Promise<PlaneLabel[]>
  listMembers: (args: { projectIdOrKey: string; siteId?: string }) => Promise<PlaneUser[]>
  listIssues: (args?: PlaneListIssuesArgs) => Promise<PlaneIssue[]>
  getIssue: (args: { keyOrUrl: string; siteId?: string }) => Promise<PlaneIssue | null>
  issueComments: (args: { keyOrUrl: string; siteId?: string }) => Promise<PlaneComment[]>
  createIssue: (args: PlaneCreateIssueArgs) => Promise<PlaneCreateIssueResult>
  updateIssue: (args: {
    keyOrUrl: string
    updates: PlaneIssueUpdate
    siteId?: string
  }) => Promise<PlaneMutationResult>
  addIssueComment: (args: {
    keyOrUrl: string
    body: string
    siteId?: string
  }) => Promise<{ ok: true; id: string; key: string; url: string } | { ok: false; error: string }>
}
