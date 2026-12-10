import { describe, expect, it, vi } from 'vitest'
import {
  describeAutomationEventTrigger,
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from '../../cli/automations/automation-event-trigger-spec'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { PlaneComment, PlaneIssue, PlaneSite } from '../../shared/plane/plane-types'
import { deliverBotRunResult, type BotRunDeliveryDependencies } from '../bots/bot-run-results'
import { connectorTriggers, triggerRunEvent } from '../connector-cloud/connector-triggers'
import { PlaneTriggerChecker } from './plane-trigger-checker'
import type { PlaneTriggerState } from './plane-trigger-state'

const SITE: PlaneSite = {
  id: 'site-local',
  baseUrl: 'http://plane.internal:18880',
  workspaceSlug: 'demo',
  displayName: 'Local Plane',
  viewerId: 'user-1',
  viewerDisplayName: 'Alex',
  viewerEmail: 'alex@example.com'
}

function makeIssue(overrides: Partial<PlaneIssue> = {}): PlaneIssue {
  return {
    id: 'issue-uuid-1',
    sequenceId: 301,
    key: 'VIC-301',
    siteId: SITE.id,
    siteName: SITE.displayName,
    workspaceSlug: SITE.workspaceSlug,
    title: 'Initial issue',
    description: 'Investigate pipeline latency',
    url: 'http://plane.internal:18880/demo/projects/proj-vic/issues/issue-uuid-1',
    project: { id: 'proj-vic', identifier: 'VIC', name: 'Victoria' },
    state: { id: 'st-todo', name: 'Todo', group: 'unstarted', color: '#3b82f6' },
    priority: 'high',
    labels: [],
    assignees: [],
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:00:00.000Z',
    ...overrides
  }
}

describe('Plane local triggers, cloud exclusion, and result writeback', () => {
  it('parses, formats, and describes plane.* triggers cleanly', () => {
    const parsed = parseAutomationEventTrigger(
      'plane.issue_created in=vic,ard subject=vic-301 contains="deploy failure"'
    )
    expect(parsed.source).toBe('plane')
    expect(parsed.event).toBe('issue_created')
    expect(formatAutomationEventTrigger(parsed)).toBe(
      'plane.issue_created in=ARD,VIC subject=VIC-301 contains="deploy failure"'
    )
    expect(describeAutomationEventTrigger(parsed)).toContain('a Plane issue is created')
  })

  it('never sends Plane triggers to Orca Cloud and rejects forged cloud deliveries', () => {
    const planeRule = parseAutomationEventTrigger('plane.issue_created in=VIC')
    const automations = [
      {
        id: 'auto-1',
        enabled: true,
        missedRunGraceMinutes: 30,
        bot: { botId: 'bot-1', runsIn: 'new' as const, resultsTo: 'chat' as const },
        on: [planeRule]
      }
    ]
    expect(connectorTriggers(automations)).toEqual([])
    expect(
      triggerRunEvent(automations, [{ id: 'bot-1' }], {
        automationId: 'auto-1',
        triggerId: planeRule.id,
        botId: 'bot-1',
        event: { key: 'k1', occurredAt: 1_700_000_000_000, actorId: 'u1' }
      })
    ).toBeNull()
  })

  it('seeds without backlog replay, emits created/moved/assigned/comment events, deduplicates, and backs off on 429', async () => {
    let now = 1_700_000_000_000
    let state: PlaneTriggerState = { sites: {} }
    let issues: PlaneIssue[] = [makeIssue()]
    let commentsByKey: Record<string, PlaneComment[]> = {
      'VIC-301': [
        {
          id: 'c-old',
          body: 'Old historical comment',
          createdAt: '2026-11-28T09:00:00.000Z',
          actor: { id: 'u2', displayName: 'Sam' }
        }
      ]
    }
    let failNextWith429 = false
    const fired: { automationId: string; event: AutomationRunEvent }[] = []

    const createdRule = parseAutomationEventTrigger('plane.issue_created in=VIC')
    const movedRule = parseAutomationEventTrigger('plane.issue_moved in=VIC')
    const assignedRule = parseAutomationEventTrigger('plane.assigned in=VIC')
    const commentRule = parseAutomationEventTrigger('plane.comment in=VIC contains=ready')

    const checker = new PlaneTriggerChecker({
      automations: () => [
        {
          id: 'auto-plane',
          enabled: true,
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
          on: [createdRule, movedRule, assignedRule, commentRule]
        }
      ],
      bots: () => [{ id: 'bot-1', plane: true }],
      sites: () => [SITE],
      listIssues: async () => {
        if (failNextWith429) {
          throw new Error('Plane API error (HTTP 429): rate limit exceeded')
        }
        return issues
      },
      getComments: async (key) => commentsByKey[key] ?? [],
      runForEvent: async (automationId, event) => {
        fired.push({ automationId, event })
      },
      readState: () => structuredClone(state),
      writeState: (next) => {
        state = structuredClone(next)
      },
      now: () => now
    })

    // First tick seeds without firing existing backlog.
    await checker.tick()
    expect(fired).toEqual([])
    expect(state.sites[SITE.id]?.seededAt).toBe(now)

    // Second tick: move VIC-301, assign it, add a matching comment, and create VIC-302 + ARD-1 (filtered out).
    now += 60_000
    issues = [
      makeIssue({
        state: { id: 'st-prog', name: 'In Progress', group: 'started', color: '#f59e0b' },
        assignees: [{ id: 'user-1', displayName: 'Alex' }],
        updatedAt: '2026-11-28T10:05:00.000Z'
      }),
      makeIssue({
        id: 'issue-uuid-2',
        sequenceId: 302,
        key: 'VIC-302',
        title: 'Fresh VIC task',
        createdAt: '2026-11-28T10:05:00.000Z',
        updatedAt: '2026-11-28T10:05:00.000Z'
      }),
      makeIssue({
        id: 'issue-uuid-3',
        sequenceId: 1,
        key: 'ARD-1',
        title: 'Other project task',
        project: { id: 'proj-ard', identifier: 'ARD', name: 'ARD' },
        createdAt: '2026-11-28T10:05:00.000Z',
        updatedAt: '2026-11-28T10:05:00.000Z'
      })
    ]
    commentsByKey['VIC-301'] = [
      ...commentsByKey['VIC-301'],
      {
        id: 'c-new',
        body: 'Build is ready for review',
        createdAt: '2026-11-28T10:05:00.000Z',
        actor: { id: 'u2', displayName: 'Sam' }
      }
    ]

    await checker.tick()
    expect(fired.map((entry) => `${entry.event.event}:${entry.event.subject}`)).toEqual([
      'issue_moved:VIC-301',
      'assigned:VIC-301',
      'comment:VIC-301',
      'issue_created:VIC-302'
    ])

    // Third tick with unchanged data fires nothing (deduped).
    now += 60_000
    await checker.tick()
    expect(fired).toHaveLength(4)

    // HTTP 429 triggers backoff; next tick within backoff window skips polling.
    failNextWith429 = true
    now += 60_000
    await checker.tick()
    failNextWith429 = false
    issues = [
      ...issues,
      makeIssue({
        id: 'issue-uuid-4',
        sequenceId: 303,
        key: 'VIC-303',
        title: 'Created during backoff',
        createdAt: '2026-11-28T10:07:00.000Z',
        updatedAt: '2026-11-28T10:07:00.000Z'
      })
    ]
    now += 30_000 // still inside 60s 429 backoff
    await checker.tick()
    expect(fired).toHaveLength(4)

    now += 35_000 // past backoff window -> resumes and fires VIC-303
    await checker.tick()
    expect(fired.map((entry) => entry.event.subject)).toContain('VIC-303')
  })

  it('writes bot automation results directly to Plane comments even when signed out of Orca Cloud', async () => {
    const postToPlane = vi.fn().mockResolvedValue({ ok: true as const })
    const deps: BotRunDeliveryDependencies = {
      sendToChat: vi.fn(),
      noteToChat: vi.fn(),
      homeOf: vi.fn(),
      postAsBot: vi.fn(),
      cloudSignedOut: () => true,
      noteToRun: vi.fn(),
      replyInThread: vi.fn(),
      turnForOf: vi.fn(),
      postToPlane,
      notify: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot record fields read by deliverBotRunResult in test.
    const testBot = { id: 'bot-1', name: 'Scout', agent: 'claude' } as unknown as Parameters<
      typeof deliverBotRunResult
    >[1]['bot']

    const completion = await deliverBotRunResult(deps, {
      automation: {
        id: 'auto-1',
        name: 'Triage VIC',
        dtstart: 0,
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: { planeIssue: 'VIC-301' } }
      },
      run: { id: 'run-1', trigger: 'event' },
      bot: testBot,
      target: { runsIn: 'new', resultsTo: { planeIssue: 'VIC-301' } },
      sessionId: 'orca_session_id:11111111-1111-1111-1111-111111111111',
      ended: { outcome: 'success', message: 'Root cause isolated and patch verified.' }
    })

    expect(completion.status).toBe('completed')
    expect(completion.error).toBeUndefined()
    expect(postToPlane).toHaveBeenCalledWith('VIC-301', 'Root cause isolated and patch verified.')
    expect(deps.postAsBot).not.toHaveBeenCalled()
  })
})
