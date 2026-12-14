import { describe, expect, it, vi } from 'vitest'
import { getBotTargetEditFlags } from '../../cli/automations/automation-bot-create'
import { formatAutomationResultsTo } from '../../cli/automations/automation-results-to'
import { botResultsPlace } from '../../shared/automation-bot-target'
import {
  botResultsToChoice,
  botResultsToOf,
  isSameBotTarget,
  missingBotResultsPlace,
  trimmedBotTarget,
  withBotResultsPlace
} from '../../shared/automations/bot-automation-target-edit'
import { parseLarkAutomationTarget } from '../../shared/automations/lark-results-target'
import type { Bot } from '../../shared/bot-types'
import { botPackageResults } from '../../shared/bots/bot-package-constants'
import { AutomationBotTarget } from '../../shared/rpc-contract/automation-bot-params'
import { deliverBotRunResult, type BotRunDeliveryDependencies } from '../bots/bot-run-results'
import type { ConnectorRefResolver } from '../connector-cloud/connector-ref-resolution'
import { withPlaceRefs } from './bot-automation-place-refs'
import { migrateBotAutomationPlaces } from './bot-automation-ref-migration'

const BOT: Bot = {
  id: 'bot-ops',
  name: 'OpsBot',
  hostId: 'local',
  folder: 'ops',
  folderWorkspaceId: 'fw-ops',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

describe('automations --results-to lark:<target>', () => {
  it('parses, validates, edits, packages, and formats all lark target forms', () => {
    expect(parseLarkAutomationTarget('owner')).toEqual({ target: 'owner', normalized: 'owner' })
    expect(parseLarkAutomationTarget('lark:oc_group_1')).toEqual({
      target: 'oc_group_1',
      normalized: 'oc_group_1'
    })
    expect(parseLarkAutomationTarget('cli_aabb0011:owner')).toEqual({
      appId: 'cli_aabb0011',
      target: 'owner',
      normalized: 'cli_aabb0011:owner'
    })
    expect(parseLarkAutomationTarget('lark:cli_aabb0011:oc_group_1')).toEqual({
      appId: 'cli_aabb0011',
      target: 'oc_group_1',
      normalized: 'cli_aabb0011:oc_group_1'
    })
    expect(parseLarkAutomationTarget('ou_stranger')).toBeNull()
    expect(parseLarkAutomationTarget('bad:owner')).toBeNull()
    expect(parseLarkAutomationTarget('')).toBeNull()

    expect(
      AutomationBotTarget.safeParse({
        botId: BOT.id,
        runsIn: 'new',
        resultsTo: { lark: 'owner' }
      }).success
    ).toBe(true)

    expect(botResultsPlace({ lark: 'oc_group_1' })).toBe('oc_group_1')
    expect(botResultsToChoice({ lark: 'owner' })).toBe('lark')
    expect(botResultsToOf('lark')).toEqual({ lark: '' })
    expect(missingBotResultsPlace({ resultsTo: { lark: '' } })).toBe('lark')
    expect(missingBotResultsPlace({ resultsTo: { lark: 'ou_stranger' } })).toBe('lark')
    expect(missingBotResultsPlace({ resultsTo: { lark: 'owner' } })).toBeNull()
    expect(withBotResultsPlace({ lark: '' }, 'oc_group_1')).toEqual({ lark: 'oc_group_1' })
    expect(
      trimmedBotTarget({ botId: BOT.id, runsIn: 'new', resultsTo: { lark: ' owner ' } })
    ).toEqual({
      botId: BOT.id,
      runsIn: 'new',
      resultsTo: { lark: 'owner' }
    })
    expect(
      isSameBotTarget(
        { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } },
        { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'oc_1' } }
      )
    ).toBe(false)
    expect(botPackageResults({ lark: 'owner' })).toBe('lark-chat')

    expect(formatAutomationResultsTo({ runsIn: 'new', resultsTo: { lark: 'owner' } })).toContain(
      'Feishu / Lark (owner DM)'
    )
    expect(
      formatAutomationResultsTo({ runsIn: 'new', resultsTo: { lark: 'oc_group_1' } })
    ).toContain('Feishu / Lark (oc_group_1)')
  })

  it('parses CLI --results-to lark:... flags and rejects malformed lark targets', () => {
    expect(
      getBotTargetEditFlags(new Map<string, string | boolean>([['results-to', 'lark:owner']]))
    ).toEqual({ resultsTo: { lark: 'owner' } })

    expect(
      getBotTargetEditFlags(
        new Map<string, string | boolean>([['results-to', 'lark:cli_app1:oc_team']])
      )
    ).toEqual({ resultsTo: { lark: 'cli_app1:oc_team' } })

    expect(() =>
      getBotTargetEditFlags(new Map<string, string | boolean>([['results-to', 'lark:ou_stranger']]))
    ).toThrow(/lark:owner/)
  })

  it('skips Orca Cloud ref resolution in both withPlaceRefs and migrateBotAutomationPlaces', async () => {
    const resolve = vi.fn<ConnectorRefResolver>(async () => {
      throw new Error('Orca Cloud must not be called for local Lark targets')
    })

    const savedOwner = await withPlaceRefs(resolve, BOT.id, { resultsTo: { lark: ' owner ' } })
    expect(savedOwner.resultsTo).toEqual({ lark: 'owner' })

    const savedChat = await withPlaceRefs(resolve, BOT.id, {
      resultsTo: { lark: 'cli_app1:oc_group_1' }
    })
    expect(savedChat.resultsTo).toEqual({ lark: 'cli_app1:oc_group_1' })

    await expect(
      withPlaceRefs(resolve, BOT.id, { resultsTo: { lark: 'ou_not_allowed' } })
    ).rejects.toThrow(/Feishu \/ Lark/)
    expect(resolve).not.toHaveBeenCalled()

    const update = vi.fn(async () => {})
    const rewritten = await migrateBotAutomationPlaces(
      {
        list: () => [
          {
            id: 'auto-lark-1',
            bot: { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } }
          }
        ],
        update
      },
      resolve
    )
    expect(rewritten).toBe(0)
    expect(update).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('delivers automation run results locally via postToLark even when Orca Cloud is signed out', async () => {
    const postToLark = vi.fn<NonNullable<BotRunDeliveryDependencies['postToLark']>>(async () => ({
      ok: true
    }))
    const postAsBot = vi.fn(() => null)
    const deps: BotRunDeliveryDependencies = {
      notify: vi.fn(),
      noteToChat: vi.fn(async () => undefined),
      homeOf: () => 'owner',
      sendToChat: vi.fn(async () => undefined),
      postAsBot,
      cloudSignedOut: () => true,
      noteToRun: vi.fn(async () => undefined),
      replyInThread: vi.fn(() => null),
      turnForOf: vi.fn(async () => 'owner' as const),
      postToLark
    }

    const res = await deliverBotRunResult(deps, {
      automation: {
        id: 'auto-1',
        name: 'Nightly Health Check',
        dtstart: 1,
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } }
      },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: BOT,
      target: { runsIn: 'new', resultsTo: { lark: 'owner' } },
      sessionId: 'sess-1',
      ended: { outcome: 'success', message: 'All systems healthy.' }
    })
    expect(res.status).toBe('completed')
    expect(res.error).toBeUndefined()
    expect(postToLark).toHaveBeenCalledWith(
      BOT,
      'owner',
      'All systems healthy.',
      'Nightly Health Check'
    )
    expect(postAsBot).not.toHaveBeenCalled()

    postToLark.mockResolvedValueOnce({ ok: false, error: 'Owner not paired' })
    const failed = await deliverBotRunResult(deps, {
      automation: {
        id: 'auto-1',
        name: 'Nightly Health Check',
        dtstart: 1,
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } }
      },
      run: { id: 'run-2', trigger: 'scheduled' },
      bot: BOT,
      target: { runsIn: 'new', resultsTo: { lark: 'owner' } },
      sessionId: 'sess-2',
      ended: { outcome: 'success', message: 'Body' }
    })
    expect(failed.error).toBe('Owner not paired')
  })
})
