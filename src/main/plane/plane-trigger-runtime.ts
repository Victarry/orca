// Local Plane rules ride the host's automation tick (60s) beside Google triggers.
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getPlaneIssueComments } from './plane-issue-comments'
import { listPlaneIssues } from './plane-issue-read'
import { listPlaneSites } from './plane-site-store'
import { PlaneTriggerChecker } from './plane-trigger-checker'
import { readPlaneTriggerState, writePlaneTriggerState } from './plane-trigger-state'

export function bindPlaneTriggersToAutomations(
  service: Pick<AutomationService, 'onTick' | 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots'>,
  runtime: Pick<OrcaRuntimeService, 'runAutomationForEvent'>
): void {
  const checker = new PlaneTriggerChecker({
    automations: () => store.listAutomations(),
    bots: () => store.getBots(),
    sites: () => listPlaneSites(),
    listIssues: (args) => listPlaneIssues(args),
    getComments: (keyOrUrl, siteId) => getPlaneIssueComments(keyOrUrl, siteId),
    runForEvent: (automationId, event) => runtime.runAutomationForEvent(automationId, event),
    readState: () => readPlaneTriggerState(),
    writeState: (state) => writePlaneTriggerState(state),
    now: () => Date.now()
  })
  const previousTick = service.onTick
  service.onTick = () => {
    previousTick?.()
    void checker.tick()
  }
  const stop = service.stop.bind(service)
  service.stop = () => {
    checker.stop()
    stop()
  }
}
