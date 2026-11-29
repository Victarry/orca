import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const PLANE_IPC_CHANNELS = [
  'plane:connect',
  'plane:disconnect',
  'plane:selectSite',
  'plane:status',
  'plane:testConnection',
  'plane:listProjects',
  'plane:listStates',
  'plane:listLabels',
  'plane:listMembers',
  'plane:listIssues',
  'plane:getIssue',
  'plane:issueComments',
  'plane:createIssue',
  'plane:updateIssue',
  'plane:addIssueComment'
] as const

export function registerLazyPlaneHandlers(): void {
  registerLazyIpcHandleGroup(PLANE_IPC_CHANNELS, async (ipc) => {
    const { registerPlaneHandlers } = await import('./register-handlers')
    registerPlaneHandlers(ipc)
  })
}
