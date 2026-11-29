// Rule filtering and AutomationRunEvent builders for local self-hosted Plane triggers.
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { AutomationPlaneTrigger } from '../../shared/automation-plane-triggers'
import type { PlaneIssue } from '../../shared/plane/plane-types'

export type PlaneRuleTarget = {
  automationId: string
  botId: string
  rule: AutomationPlaneTrigger
}

export function isPlaneRateLimitError(error: unknown): boolean {
  return error instanceof Error && /\b429\b|rate.?limit/i.test(error.message)
}

export function matchesPlaneRuleFilters(
  rule: AutomationPlaneTrigger,
  issue: PlaneIssue,
  eventText: string
): boolean {
  if (rule.in?.length) {
    const projectKey = issue.project.identifier.toUpperCase()
    if (!rule.in.some((entry) => entry.toUpperCase() === projectKey)) {
      return false
    }
  }
  if (rule.subject && issue.key.toUpperCase() !== rule.subject.toUpperCase()) {
    return false
  }
  if (rule.textContains) {
    const needle = rule.textContains.toLowerCase()
    const haystack =
      `${issue.key} ${issue.title} ${issue.description ?? ''} ${eventText}`.toLowerCase()
    if (!haystack.includes(needle)) {
      return false
    }
  }
  return true
}

export function issueMatchesCommentScope(
  targets: readonly PlaneRuleTarget[],
  issue: PlaneIssue
): boolean {
  return targets.some((target) => {
    if (target.rule.subject && target.rule.subject.toUpperCase() !== issue.key.toUpperCase()) {
      return false
    }
    if (
      target.rule.in?.length &&
      !target.rule.in.some((p) => p.toUpperCase() === issue.project.identifier.toUpperCase())
    ) {
      return false
    }
    return true
  })
}

export function buildPlaneRunEvent(args: {
  rule: AutomationPlaneTrigger
  siteId: string
  issue: PlaneIssue
  key: string
  occurredAt: number
  text: string
  actor?: string
}): AutomationRunEvent {
  const { rule, siteId, issue, key, occurredAt, text, actor } = args
  return {
    triggerId: rule.id,
    source: 'plane',
    event: rule.event,
    key,
    subject: issue.key,
    occurredAt,
    ...(actor ? { actor } : {}),
    place: issue.project.identifier,
    url: issue.url,
    text,
    plane: {
      siteId,
      issueKey: issue.key,
      projectKey: issue.project.identifier
    }
  }
}
