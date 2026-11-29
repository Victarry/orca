import { ipcRenderer } from 'electron'
import type {
  PlaneConnectArgs,
  PlaneCreateIssueArgs,
  PlaneIssueUpdate,
  PlaneListIssuesArgs,
  PlaneSiteSelection
} from '../../../shared/plane/plane-types'
import type { PreloadApi } from '../../api-types'

export const planeApi = {
  connect: (args: PlaneConnectArgs) => ipcRenderer.invoke('plane:connect', args),
  disconnect: (args?: { siteId?: string }): Promise<void> =>
    ipcRenderer.invoke('plane:disconnect', args),
  selectSite: (args: { siteId: PlaneSiteSelection }) =>
    ipcRenderer.invoke('plane:selectSite', args),
  status: () => ipcRenderer.invoke('plane:status'),
  testConnection: (args?: { siteId?: string }) => ipcRenderer.invoke('plane:testConnection', args),
  listProjects: (args?: { siteId?: PlaneSiteSelection }) =>
    ipcRenderer.invoke('plane:listProjects', args),
  listStates: (args: { projectIdOrKey: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:listStates', args),
  listLabels: (args: { projectIdOrKey: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:listLabels', args),
  listMembers: (args: { projectIdOrKey: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:listMembers', args),
  listIssues: (args?: PlaneListIssuesArgs) => ipcRenderer.invoke('plane:listIssues', args),
  getIssue: (args: { keyOrUrl: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:getIssue', args),
  issueComments: (args: { keyOrUrl: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:issueComments', args),
  createIssue: (args: PlaneCreateIssueArgs) => ipcRenderer.invoke('plane:createIssue', args),
  updateIssue: (args: { keyOrUrl: string; updates: PlaneIssueUpdate; siteId?: string }) =>
    ipcRenderer.invoke('plane:updateIssue', args),
  addIssueComment: (args: { keyOrUrl: string; body: string; siteId?: string }) =>
    ipcRenderer.invoke('plane:addIssueComment', args)
} satisfies PreloadApi['plane']
