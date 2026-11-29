// Local polling engine for self-hosted Plane triggers (`plane.*`). Runs on the host automation
// tick (60s), never contacts Orca Cloud, seeds initial state without backlog replay, and backs off
// cleanly on HTTP 429 or transient errors.
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { isPlaneTrigger, type AutomationPlaneTrigger } from '../../shared/automation-plane-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { PlaneComment, PlaneIssue, PlaneSite } from '../../shared/plane/plane-types'
import {
  buildPlaneRunEvent,
  isPlaneRateLimitError,
  issueMatchesCommentScope,
  matchesPlaneRuleFilters,
  type PlaneRuleTarget
} from './plane-trigger-match'
import type {
  PlaneIssueSnapshot,
  PlaneSiteTriggerState,
  PlaneTriggerState
} from './plane-trigger-state'

const MAX_BACKOFF_MS = 30 * 60_000
const RATE_LIMIT_BACKOFF_MS = 60_000
const ERROR_BACKOFF_MS = 5 * 60_000
const MAX_REMEMBERED_FIRES = 500
const MAX_SEEN_COMMENT_IDS = 100
const MAX_ISSUES_PER_POLL = 100

export type PlaneTriggerCheckerDeps = {
  automations(): readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  bots(): readonly Pick<Bot, 'id' | 'plane'>[]
  sites(): readonly PlaneSite[] | Promise<readonly PlaneSite[]>
  listIssues(args: {
    siteId: string
    projectIdOrKey?: string
    limit?: number
    strict?: boolean
  }): Promise<PlaneIssue[]>
  getComments(keyOrUrl: string, siteId: string): Promise<PlaneComment[]>
  runForEvent(automationId: string, event: AutomationRunEvent): Promise<unknown>
  readState(): PlaneTriggerState | Promise<PlaneTriggerState>
  writeState(state: PlaneTriggerState): void | Promise<void>
  now(): number
}

export class PlaneTriggerChecker {
  private checking = false
  private stopped = false
  private readonly backoff = new Map<string, { until: number; failures: number }>()
  private readonly fired = new Set<string>()

  constructor(private readonly deps: PlaneTriggerCheckerDeps) {}

  tick(): Promise<void> {
    if (this.checking || this.stopped) {
      return Promise.resolve()
    }
    this.checking = true
    return this.check()
      .catch((error: unknown) => console.warn('[plane] trigger check failed', error))
      .finally(() => {
        this.checking = false
      })
  }

  stop(): void {
    this.stopped = true
  }

  private collectTargets(): PlaneRuleTarget[] {
    const botsById = new Map(this.deps.bots().map((bot) => [bot.id, bot]))
    const targets: PlaneRuleTarget[] = []
    for (const automation of this.deps.automations()) {
      if (!automation.enabled || !automation.bot) {
        continue
      }
      const bot = botsById.get(automation.bot.botId)
      if (!bot || bot.plane === false) {
        continue
      }
      for (const rule of automation.on ?? []) {
        if (isPlaneTrigger(rule)) {
          targets.push({ automationId: automation.id, botId: bot.id, rule })
        }
      }
    }
    return targets
  }

  private async check(): Promise<void> {
    const targets = this.collectTargets()
    const sites = await this.deps.sites()
    const state = await this.deps.readState()
    const before = JSON.stringify(state)
    const now = this.deps.now()
    const activeSiteIds = new Set<string>()
    for (const site of sites) {
      const siteTargets = targets.filter((t) => !t.rule.siteId || t.rule.siteId === site.id)
      if (siteTargets.length === 0) {
        continue
      }
      activeSiteIds.add(site.id)
      await this.guarded(site.id, now, () => this.checkSite(site, siteTargets, state, now))
    }
    for (const siteId of Object.keys(state.sites)) {
      if (!activeSiteIds.has(siteId)) {
        delete state.sites[siteId]
      }
    }
    if (JSON.stringify(state) !== before) {
      await this.deps.writeState(state)
    }
  }

  private async guarded(siteId: string, now: number, run: () => Promise<void>): Promise<void> {
    const paused = this.backoff.get(siteId)
    if (paused && now < paused.until) {
      return
    }
    try {
      await run()
      this.backoff.delete(siteId)
    } catch (error) {
      const failures = (paused?.failures ?? 0) + 1
      const base = isPlaneRateLimitError(error) ? RATE_LIMIT_BACKOFF_MS : ERROR_BACKOFF_MS
      this.backoff.set(siteId, {
        failures,
        until: now + Math.min(base * 2 ** (failures - 1), MAX_BACKOFF_MS)
      })
      if (failures === 1) {
        console.warn(`[plane] trigger poll for site ${siteId} failed; backing off`, error)
      }
    }
  }

  private async listIssuesForSite(
    siteId: string,
    targets: readonly PlaneRuleTarget[]
  ): Promise<PlaneIssue[]> {
    const narrowProjects = targets.every((t) => (t.rule.in?.length ?? 0) > 0)
      ? [...new Set(targets.flatMap((t) => t.rule.in ?? []))]
      : null
    if (!narrowProjects) {
      return this.deps.listIssues({ siteId, limit: MAX_ISSUES_PER_POLL, strict: true })
    }
    const results = await Promise.all(
      narrowProjects.map((projectIdOrKey) =>
        this.deps.listIssues({ siteId, projectIdOrKey, limit: MAX_ISSUES_PER_POLL, strict: true })
      )
    )
    const byKey = new Map<string, PlaneIssue>()
    for (const batch of results) {
      for (const issue of batch) {
        byKey.set(issue.key, issue)
      }
    }
    return [...byKey.values()]
  }

  private async checkSite(
    site: PlaneSite,
    targets: readonly PlaneRuleTarget[],
    state: PlaneTriggerState,
    now: number
  ): Promise<void> {
    const issues = await this.listIssuesForSite(site.id, targets)
    const siteState: PlaneSiteTriggerState = (state.sites[site.id] ??= { issues: {} })
    const commentTargets = targets.filter((t) => t.rule.event === 'comment')

    if (!siteState.seededAt) {
      for (const issue of issues) {
        const seenCommentIds =
          commentTargets.length > 0
            ? (await this.deps.getComments(issue.key, site.id).catch(() => []))
                .map((c) => c.id)
                .slice(-MAX_SEEN_COMMENT_IDS)
            : []
        siteState.issues[issue.key] = this.snapshotOf(issue, seenCommentIds)
      }
      siteState.seededAt = now
      return
    }

    for (const issue of issues) {
      const prev = siteState.issues[issue.key]
      const assigneeIds = issue.assignees.map((u) => u.id).sort()
      let seenCommentIds = prev?.seenCommentIds ?? []

      if (!prev) {
        await this.emitMatching(targets, 'issue_created', site.id, issue, {
          key: `plane:${site.id}:created:${issue.key}`,
          occurredAt: Date.parse(issue.createdAt) || now,
          text: `${issue.key}: ${issue.title}${issue.description ? `\n\n${issue.description}` : ''}`
        })
        if (assigneeIds.length > 0) {
          await this.emitMatching(targets, 'assigned', site.id, issue, {
            key: `plane:${site.id}:assigned:${issue.key}:${assigneeIds.join(',')}`,
            occurredAt: Date.parse(issue.updatedAt) || now,
            text: `${issue.key}: ${issue.title}\nAssigned to: ${issue.assignees.map((u) => u.displayName).join(', ')}`
          })
        }
      } else {
        if (prev.stateId !== issue.state.id || prev.stateName !== issue.state.name) {
          await this.emitMatching(targets, 'issue_moved', site.id, issue, {
            key: `plane:${site.id}:moved:${issue.key}:${issue.state.id}:${issue.updatedAt}`,
            occurredAt: Date.parse(issue.updatedAt) || now,
            text: `${issue.key}: ${issue.title}\nState: ${prev.stateName} -> ${issue.state.name}`
          })
        }
        const added = issue.assignees.filter((u) => !prev.assigneeIds.includes(u.id))
        if (added.length > 0) {
          await this.emitMatching(targets, 'assigned', site.id, issue, {
            key: `plane:${site.id}:assigned:${issue.key}:${added
              .map((u) => u.id)
              .sort()
              .join(',')}:${issue.updatedAt}`,
            occurredAt: Date.parse(issue.updatedAt) || now,
            text: `${issue.key}: ${issue.title}\nAssigned to: ${added.map((u) => u.displayName).join(', ')}`
          })
        }
      }

      if (
        commentTargets.length > 0 &&
        (!prev || prev.updatedAt !== issue.updatedAt) &&
        issueMatchesCommentScope(commentTargets, issue)
      ) {
        const comments = await this.deps.getComments(issue.key, site.id)
        const seen = new Set(seenCommentIds)
        for (const comment of comments) {
          if (seen.has(comment.id)) {
            continue
          }
          seen.add(comment.id)
          await this.emitMatching(commentTargets, 'comment', site.id, issue, {
            key: `plane:${site.id}:comment:${issue.key}:${comment.id}`,
            occurredAt: Date.parse(comment.createdAt) || now,
            text: comment.body,
            actor: comment.actor?.displayName
          })
        }
        seenCommentIds = [...seen].slice(-MAX_SEEN_COMMENT_IDS)
      }

      siteState.issues[issue.key] = this.snapshotOf(issue, seenCommentIds)
    }
  }

  private snapshotOf(issue: PlaneIssue, seenCommentIds: string[]): PlaneIssueSnapshot {
    return {
      stateId: issue.state.id,
      stateName: issue.state.name,
      assigneeIds: issue.assignees.map((u) => u.id).sort(),
      updatedAt: issue.updatedAt,
      seenCommentIds
    }
  }

  private async emitMatching(
    targets: readonly PlaneRuleTarget[],
    eventKind: AutomationPlaneTrigger['event'],
    siteId: string,
    issue: PlaneIssue,
    details: { key: string; occurredAt: number; text: string; actor?: string }
  ): Promise<void> {
    for (const target of targets) {
      if (
        target.rule.event !== eventKind ||
        !matchesPlaneRuleFilters(target.rule, issue, details.text)
      ) {
        continue
      }
      await this.fire(
        target.automationId,
        buildPlaneRunEvent({ rule: target.rule, siteId, issue, ...details })
      )
    }
  }

  private async fire(automationId: string, event: AutomationRunEvent): Promise<boolean> {
    const id = `${automationId} ${event.key}`
    if (this.fired.has(id)) {
      return true
    }
    this.fired.add(id)
    if (this.fired.size > MAX_REMEMBERED_FIRES) {
      this.fired.delete(this.fired.values().next().value ?? '')
    }
    try {
      await this.deps.runForEvent(automationId, event)
      return true
    } catch (error) {
      this.fired.delete(id)
      console.warn('[plane] could not start an automation run', error)
      return false
    }
  }
}
