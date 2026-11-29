// Self-hosted Plane automation rules: polled locally on the host that holds the Plane API key, so
// they are never sent to Orca Cloud and work on air-gapped or private LAN Plane instances.

export const PLANE_EVENT_SOURCES = ['plane'] as const
export type PlaneEventSource = (typeof PLANE_EVENT_SOURCES)[number]

export const PLANE_EVENT_KINDS = ['issue_created', 'assigned', 'issue_moved', 'comment'] as const
export type PlaneEventKind = (typeof PLANE_EVENT_KINDS)[number]

const MAX_FILTER_LENGTH = 200
const MAX_PROJECTS = 10

export type AutomationPlaneTrigger = {
  id: string
  source: 'plane'
  event: PlaneEventKind
  /** Plane site id to watch; absent watches every connected Plane site on this host. */
  siteId?: string
  /** Plane project keys (e.g. ["VIC", "ARD"]); absent watches all projects in the site. */
  in?: string[]
  /** Single Plane issue key to watch (e.g. "VIC-301"). */
  subject?: string
  /** Matched case-insensitively against issue title/description or comment body. */
  textContains?: string
}

export function isPlaneTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: PlaneEventSource }> {
  return trigger.source === 'plane'
}

export function assertPlaneTrigger(trigger: AutomationPlaneTrigger): void {
  const texts = [
    trigger.id,
    trigger.siteId,
    trigger.subject,
    trigger.textContains,
    ...(trigger.in ?? [])
  ]
  if (
    texts.some((text) => (text?.length ?? 0) > MAX_FILTER_LENGTH) ||
    (trigger.in?.length ?? 0) > MAX_PROJECTS ||
    (trigger.in?.some((entry) => !entry.trim()) ?? false)
  ) {
    throw new Error(`The ${trigger.source}.${trigger.event} trigger's filters are invalid.`)
  }
}
