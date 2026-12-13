import type { RuntimeJiraCommands } from '../integrations/jira/runtime-jira-commands'
import type { RuntimePlaneCommands } from '../integrations/plane/runtime-plane-commands'
import type { RuntimeEmulatorCommands } from '../emulator/runtime-emulator-commands'

type PublicMethods<T> = Pick<T, keyof T>

export const JIRA_ASYNC_COMMAND_NAMES = [
  'jiraGenerateIssueSummary',
  'jiraConnect',
  'jiraDisconnect',
  'jiraSelectSite',
  'jiraStatus',
  'jiraReadStatus',
  'jiraTestConnection',
  'jiraSearchIssues',
  'jiraListIssues',
  'jiraCreateIssue',
  'jiraGetIssue',
  'jiraLookupIssueSummary',
  'jiraUpdateIssue',
  'jiraAddIssueComment',
  'jiraIssueComments',
  'jiraListProjects',
  'jiraListFavouriteFilters',
  'jiraListIssueTypes',
  'jiraListCreateFields',
  'jiraListPriorities',
  'jiraListAssignableUsers',
  'jiraSearchUsers',
  'jiraListTransitions',
  'jiraGetProjectStatusOrder'
] as const satisfies readonly Exclude<keyof RuntimeJiraCommands, 'jiraCancelGenerateIssueSummary'>[]

export const PLANE_ASYNC_COMMAND_NAMES = [
  'planeConnect',
  'planeDisconnect',
  'planeSelectSite',
  'planeStatus',
  'planeTestConnection',
  'planeListProjects',
  'planeListStates',
  'planeListLabels',
  'planeListMembers',
  'planeListIssues',
  'planeGetIssue',
  'planeIssueComments',
  'planeCreateIssue',
  'planeUpdateIssue',
  'planeAddIssueComment'
] as const satisfies readonly (keyof RuntimePlaneCommands)[]

export const EMULATOR_COMMAND_NAMES = [
  'emulatorTap',
  'emulatorGesture',
  'emulatorType',
  'emulatorButton',
  'emulatorRotate',
  'emulatorSyncKeyboardLayout',
  'emulatorCheckInput',
  'emulatorExec',
  'emulatorAttach',
  'emulatorList',
  'emulatorUnregisterActive',
  'emulatorListSimulators',
  'emulatorAvailability',
  'emulatorListDevices',
  'emulatorInstall',
  'emulatorLaunch',
  'emulatorPermissions',
  'emulatorAx',
  'emulatorLogcat',
  'emulatorKill',
  'emulatorShutdown',
  'emulatorExecRaw'
] as const satisfies readonly (keyof RuntimeEmulatorCommands)[]

export function createLazyPlaneCommandsLoader(): () => Promise<RuntimePlaneCommands> {
  let instance: RuntimePlaneCommands | null = null
  let pending: Promise<RuntimePlaneCommands> | null = null
  return () => {
    if (instance) {
      return Promise.resolve(instance)
    }
    if (!pending) {
      pending = import('../integrations/plane/runtime-plane-commands')
        .then(({ RuntimePlaneCommands }) => {
          instance = new RuntimePlaneCommands()
          return instance
        })
        .catch((error: unknown) => {
          pending = null
          throw error
        })
    }
    return pending
  }
}

export function bindLazyAsyncMethods<T extends object>(
  load: () => Promise<T>,
  names: readonly (keyof T)[]
): Partial<PublicMethods<T>> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fromEntries loses the key type of the names it was built from.
  return Object.fromEntries(
    names.map((name) => [
      name,
      async (...args: unknown[]) => {
        const instance = await load()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every name in names is checked against T, whose members are all methods.
        return (instance[name] as (...callArgs: unknown[]) => unknown)(...args)
      }
    ])
  ) as Partial<PublicMethods<T>>
}
