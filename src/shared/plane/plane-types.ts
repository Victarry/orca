import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

export type PlaneStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled'

export type PlanePriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'

export const PLANE_PRIORITIES: readonly PlanePriority[] = [
  'urgent',
  'high',
  'medium',
  'low',
  'none'
]

export const PLANE_STATE_GROUPS: readonly PlaneStateGroup[] = [
  'started',
  'unstarted',
  'backlog',
  'completed',
  'cancelled'
]

export type PlaneSite = {
  id: string
  baseUrl: string
  workspaceSlug: string
  displayName: string
  viewerId: string
  viewerDisplayName: string
  viewerEmail: string | null
}

export type PlaneViewer = {
  id: string
  displayName: string
  email: string | null
  avatarUrl?: string
}

export type PlaneSiteSelection = (string & {}) | 'all'

export type PlaneConnectionStatus = {
  connected: boolean
  viewer: PlaneViewer | null
  sites?: PlaneSite[]
  activeSiteId?: string | null
  selectedSiteId?: PlaneSiteSelection | null
  credentialError?: string
  credentialProtection?: SecretAtRestProtection | null
}

export type PlaneProject = {
  id: string
  identifier: string
  name: string
  description?: string
  siteId?: string
  siteName?: string
  workspaceSlug?: string
}

export type PlaneState = {
  id: string
  name: string
  group: PlaneStateGroup
  color?: string
  sequence?: number
  default?: boolean
}

export type PlaneLabel = {
  id: string
  name: string
  color?: string
}

export type PlaneUser = {
  id: string
  displayName: string
  email?: string | null
  avatarUrl?: string
}

export type PlaneIssue = {
  id: string
  sequenceId: number
  key: string
  siteId?: string
  siteName?: string
  workspaceSlug?: string
  title: string
  description?: string
  descriptionHtml?: string
  url: string
  projectUrl?: string
  project: PlaneProject
  state: PlaneState
  priority: PlanePriority
  labels: PlaneLabel[]
  assignees: PlaneUser[]
  createdAt: string
  updatedAt: string
  completedAt?: string | null
}

export type PlaneComment = {
  id: string
  body: string
  bodyHtml?: string
  createdAt: string
  updatedAt?: string
  actor?: PlaneUser
}

export type PlaneConnectArgs = {
  baseUrl: string
  workspaceSlug: string
  apiKey: string
  displayName?: string
}

export type PlaneListIssuesArgs = {
  siteId?: PlaneSiteSelection
  projectIdOrKey?: string
  stateIdOrName?: string
  search?: string
  limit?: number
  strict?: boolean
}

export type PlaneCreateIssueArgs = {
  siteId?: string
  projectIdOrKey: string
  title: string
  description?: string
  priority?: PlanePriority
  stateIdOrName?: string
  labels?: string[]
}

export type PlaneIssueUpdate = {
  title?: string
  description?: string
  priority?: PlanePriority
  stateIdOrName?: string
  labels?: string[]
  assigneeIds?: string[]
}

export type PlaneCreateIssueResult =
  | { ok: true; id: string; key: string; url: string; issue?: PlaneIssue }
  | { ok: false; error: string }

export type PlaneMutationResult = { ok: true } | { ok: false; error: string }
