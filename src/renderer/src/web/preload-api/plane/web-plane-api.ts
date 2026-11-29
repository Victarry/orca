import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'

const PLANE_NETWORK_TIMEOUT_MS = 30_000
const PLANE_SETTINGS_TIMEOUT_MS = 15_000

function planeCall<TResult>(
  method: string,
  params?: unknown,
  timeoutMs = PLANE_NETWORK_TIMEOUT_MS
) {
  return callRuntimeResult<TResult>(`plane.${method}`, params, timeoutMs)
}

export function createWebPlaneApi(): PreloadApi['plane'] {
  return {
    connect: (args) => planeCall('connect', args),
    disconnect: async (args) => {
      await planeCall('disconnect', args, PLANE_SETTINGS_TIMEOUT_MS)
    },
    selectSite: (args) => planeCall('selectSite', args, PLANE_SETTINGS_TIMEOUT_MS),
    status: () => planeCall('status', undefined, PLANE_SETTINGS_TIMEOUT_MS),
    testConnection: (args) => planeCall('testConnection', args),
    listProjects: (args) => planeCall('listProjects', args),
    listStates: (args) => planeCall('listStates', args),
    listLabels: (args) => planeCall('listLabels', args),
    listMembers: (args) => planeCall('listMembers', args),
    listIssues: (args) => planeCall('listIssues', args),
    getIssue: (args) => planeCall('getIssue', args),
    issueComments: (args) => planeCall('issueComments', args),
    createIssue: (args) => planeCall('createIssue', args),
    updateIssue: (args) => planeCall('updateIssue', args),
    addIssueComment: (args) => planeCall('addIssueComment', args)
  }
}
