import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { assertAutomationLarkTargetAllowed } from '../lark/lark-automation-guard'
import { deliverAutomationToLark } from '../lark/lark-proactive-delivery'
import type { LarkAppRuntimeState, LarkHostService } from '../lark/lark-host-service'
import type { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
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

  it('passes full untruncated 12 KiB and 32 KiB run results to postToLark instead of 8 KiB cloud cap (P1 #7)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const APP_ID = 'cli_aabbccddeeff0011'
    const sendMessage = vi.fn(async (_input: Record<string, unknown>) => ({
      messageId: 'om_auto_1'
    }))
    const uploadFile = vi.fn(
      async (_input: { fileName: string; fileType: string; bytes: Buffer }) => ({
        fileKey: 'file_reply_md'
      })
    )
    const listChats = vi.fn(async () => ({ items: [], hasMore: false }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub REST client for delivery test.
    const client = { sendMessage, uploadFile, listChats } as unknown as LarkRestClient
    const appState: LarkAppRuntimeState = {
      appId: APP_ID,
      region: 'feishu',
      botId: BOT.id,
      ownerOpenId: 'ou_owner',
      autoReplyChatIds: [],
      wsState: 'connected',
      wsHistory: [],
      apiErrors: []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal LarkHostService stub.
    const larkHost = {
      stateStore: new LarkStateStore(':memory:'),
      listAppStates: vi.fn(async () => [appState]),
      getRestClient: vi.fn(() => client),
      credentialStore: { getApp: vi.fn(async () => null) }
    } as unknown as LarkHostService
    const runtime = { larkHost, ensureLarkHost: vi.fn(async () => larkHost) }
    const deps: BotRunDeliveryDependencies = {
      notify: vi.fn(),
      noteToChat: vi.fn(async () => undefined),
      homeOf: () => 'owner',
      sendToChat: vi.fn(async () => undefined),
      postAsBot: vi.fn(() => null),
      cloudSignedOut: () => true,
      noteToRun: vi.fn(async () => undefined),
      replyInThread: vi.fn(() => null),
      turnForOf: vi.fn(async () => 'owner' as const),
      postToLark: (bot, target, body, title) =>
        deliverAutomationToLark(runtime, bot, target, body, title)
    }

    // 1. 12 KiB (> 8 KiB cloud limit, < 24 KB Lark card limit) -> single complete card, no reply.md.
    const body12k = `${'A'.repeat(12 * 1024 - 16)}-END-12K-MARKER`
    await deliverBotRunResult(deps, {
      automation: {
        id: 'auto-12k',
        name: '12K Report',
        dtstart: 1,
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } }
      },
      run: { id: 'run-12k', trigger: 'scheduled' },
      bot: BOT,
      target: { runsIn: 'new', resultsTo: { lark: 'owner' } },
      sessionId: 'sess-12k',
      ended: { outcome: 'success', message: body12k }
    })
    expect(uploadFile).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(sendMessage.mock.calls[0]?.[0])).toContain('-END-12K-MARKER')

    // 2. 32 KiB (> 24 KB Lark card limit) -> summary card + complete 32 KiB reply.md attachment.
    sendMessage.mockClear()
    uploadFile.mockClear()
    const body32k = `${'Long line of output.\n'.repeat(1_600)}-END-32K-MARKER`
    expect(Buffer.byteLength(body32k, 'utf8')).toBeGreaterThan(32 * 1024)
    await deliverBotRunResult(deps, {
      automation: {
        id: 'auto-32k',
        name: '32K Report',
        dtstart: 1,
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: { lark: 'owner' } }
      },
      run: { id: 'run-32k', trigger: 'scheduled' },
      bot: BOT,
      target: { runsIn: 'new', resultsTo: { lark: 'owner' } },
      sessionId: 'sess-32k',
      ended: { outcome: 'success', message: body32k }
    })
    expect(uploadFile).toHaveBeenCalledTimes(1)
    const uploadedBytes = uploadFile.mock.calls[0]?.[0]?.bytes
    expect(uploadedBytes?.toString('utf8')).toContain('-END-32K-MARKER')
    expect(uploadedBytes?.byteLength).toBeGreaterThan(32 * 1024)
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ msgType: 'interactive' }))
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ msgType: 'file', content: { file_key: 'file_reply_md' } })
    )
    delete process.env.ORCA_TEST_LARK_CONNECTOR
  })

  it('refuses non-owner, look-around, and unverified callers from configuring resultsTo.lark while allowing offline owner (P1 #6)', async () => {
    const SESSION = '55555555-5555-4555-8555-555555555555'
    const sessionTabs = await import('../bots/bot-session-tabs')
    vi.spyOn(sessionTabs, 'botOfSession').mockReturnValue(BOT)

    const makeCtx = (
      opts: { verified?: string; look?: boolean; tidy?: boolean } = {}
    ): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for guard test.
      ({
        runtime: {
          bots: { enabled: () => true, list: () => [BOT] },
          lookAround: {
            botOfLook: () => (opts.look ? BOT.id : null),
            botOfTidyUp: () => (opts.tidy ? BOT.id : null)
          },
          getOrchestrationDb: () => ({ getActiveDispatchForIdentity: () => undefined })
        },
        ...(opts.verified
          ? {
              orchestrationCaller: {
                address: `orca_session_id:${opts.verified}`,
                terminalHandle: null,
                paneKey: null,
                orcaSessionId: opts.verified,
                sessionId: opts.verified,
                workspaceId: 'folder:fw-ops'
              }
            }
          : {})
      }) as unknown as RpcContext

    // Non-owner Lark waking turn -> refused.
    await expect(
      assertAutomationLarkTargetAllowed({
        context: makeCtx({ verified: SESSION }),
        callerSessionId: SESSION,
        targetBotId: BOT.id,
        larkTarget: 'oc_other_group',
        readTurn: async () => ({
          turn: {
            rootItemId: 'r1',
            askers: [
              {
                kind: 'person',
                source: 'lark',
                userId: 'ou_member',
                workspaceId: 'cli_1',
                role: 'member'
              }
            ],
            askedBy: [],
            request: null,
            actingOnRequestId: null,
            requestIds: [],
            wokenAt: null
          },
          conversation: null
        })
      })
    ).rejects.toThrow(/external or non-owner/i)

    // Look-around and tidy-up runs -> refused.
    await expect(
      assertAutomationLarkTargetAllowed({
        context: makeCtx({ verified: SESSION, look: true }),
        callerSessionId: SESSION,
        targetBotId: BOT.id,
        larkTarget: 'owner'
      })
    ).rejects.toThrow(/look-around|read/i)

    // Forged callerSessionId without verified orchestrationCaller -> refused.
    await expect(
      assertAutomationLarkTargetAllowed({
        context: makeCtx(),
        callerSessionId: SESSION,
        targetBotId: BOT.id,
        larkTarget: 'oc_other_group'
      })
    ).rejects.toThrow(/external, non-owner, or unverified/i)

    // Offline owner desktop UI / owner CLI (no session evidence) -> allowed!
    await expect(
      assertAutomationLarkTargetAllowed({
        context: makeCtx(),
        targetBotId: BOT.id,
        larkTarget: 'owner'
      })
    ).resolves.toBeUndefined()
  })

  it('Item F: blocks interleaved concurrent automation.update, propagates showAutomation errors, and guards webhooks.pause/delete', async () => {
    const { AUTOMATION_METHODS } = await import('../runtime/rpc/methods/automations/automations')
    const { WEBHOOK_METHODS } = await import('../runtime/rpc/methods/webhooks')
    const { RuntimeAutomationController } =
      await import('../runtime/integrations/automations/runtime-automation-controller')
    const { assertBotPlacesUnchanged } = await import('./bot-automation-place-refs')

    const SESSION = '55555555-5555-4555-8555-555555555555'
    const sessionTabs = await import('../bots/bot-session-tabs')
    vi.spyOn(sessionTabs, 'botOfSession').mockReturnValue(BOT)

    const updateMethod = AUTOMATION_METHODS.find((m) => m.name === 'automation.update')!
    const pauseHookMethod = WEBHOOK_METHODS.find((m) => m.name === 'webhooks.pause')!
    const deleteHookMethod = WEBHOOK_METHODS.find((m) => m.name === 'webhooks.delete')!

    // 1. Interleaved concurrent edit: non-owner snapshots plain automation (no Lark resultsTo),
    // owner concurrently switches resultsTo to Lark -> write boundary rejects via unchangedSince!
    const initialAutomation = {
      id: 'auto-race-1',
      name: 'Daily Brief',
      prompt: 'old prompt',
      enabled: true,
      on: [],
      bot: { botId: BOT.id, runsIn: 'chat' as const, resultsTo: 'chat' as const }
    }
    const mutatedByOwner = {
      ...initialAutomation,
      bot: {
        botId: BOT.id,
        runsIn: 'chat' as const,
        resultsTo: { kind: 'lark' as const, lark: 'cli_aabbccddeeff0011:owner' }
      }
    }
    expect(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Automation stub for unchangedSince comparison.
      assertBotPlacesUnchanged(mutatedByOwner as never, {
        on: initialAutomation.on,
        bot: initialAutomation.bot
      })
    ).toThrow(/automation_changed|changed/i)

    // Verify automation.update passes unchangedSince snapshot from showAutomation into runtime.updateAutomation,
    // and NEVER swallows showAutomation failures!
    const updateAutomationSpy = vi.fn(async (_id, _updates, opts) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Automation stub for unchangedSince comparison.
      assertBotPlacesUnchanged(mutatedByOwner as never, opts?.unchangedSince)
      return mutatedByOwner
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context for concurrent race test.
    const raceCtx = {
      runtime: {
        bots: { enabled: () => true, list: () => [BOT] },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        showAutomation: vi.fn(() => initialAutomation),
        automationOwnerPrecondition: () => null,
        updateAutomation: updateAutomationSpy,
        getOrchestrationDb: () => ({ getActiveDispatchForIdentity: () => undefined })
      },
      orchestrationCaller: {
        address: `orca_session_id:${SESSION}`,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: SESSION,
        sessionId: SESSION,
        workspaceId: 'folder:fw-ops'
      }
    } as unknown as RpcContext

    await expect(
      updateMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid AutomationUpdate payload for RPC handler test.
        {
          id: 'auto-race-1',
          callerSessionId: SESSION,
          updates: { prompt: 'injected prompt' }
        } as never,
        raceCtx
      )
    ).rejects.toThrow(/changed/i)
    expect(updateAutomationSpy).toHaveBeenCalledWith(
      'auto-race-1',
      { prompt: 'injected prompt' },
      expect.objectContaining({
        unchangedSince: { on: initialAutomation.on, bot: initialAutomation.bot }
      })
    )

    // 2. showAutomation error is propagated (never swallowed).
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context overriding showAutomation.
    const brokenShowCtx = {
      ...raceCtx,
      runtime: {
        ...raceCtx.runtime,
        showAutomation: vi.fn(() => {
          throw new Error('automation_not_found')
        })
      }
    } as unknown as RpcContext
    await expect(
      updateMethod.handler(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid AutomationUpdate payload for missing-automation test.
        { id: 'missing-auto', callerSessionId: SESSION, updates: { prompt: 'hi' } } as never,
        brokenShowCtx
      )
    ).rejects.toThrow(/automation_not_found/i)

    // 3. Non-owner calling webhooks.pause (unpause/resume) or webhooks.delete on a Lark-targeted automation -> refused!
    const botRecipient =
      await import('../runtime/rpc/methods/orchestration/messaging/bot-recipient')
    vi.spyOn(botRecipient, 'readBotTurn').mockResolvedValue({
      turn: {
        rootItemId: 'r1',
        askers: [
          {
            kind: 'person',
            source: 'lark',
            userId: 'ou_member',
            workspaceId: 'cli_aabbccddeeff0011',
            role: 'member'
          }
        ],
        askedBy: [],
        request: null,
        actingOnRequestId: null,
        requestIds: [],
        wokenAt: null
      },
      conversation: null,
      actsFor: [
        {
          kind: 'person',
          source: 'lark',
          userId: 'ou_member',
          workspaceId: 'cli_aabbccddeeff0011',
          role: 'member'
        }
      ],
      triggeredBy: null
    })
    const webhookUpdateSpy = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal webhook RPC context.
    const webhookNonOwnerCtx = {
      runtime: {
        bots: { enabled: () => true, list: () => [BOT] },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        getOrchestrationDb: () => ({ getActiveDispatchForIdentity: () => undefined }),
        getWebhooks: () => ({
          automationOf: () => mutatedByOwner,
          lifecyclePending: async () => false
        }),
        updateAutomation: webhookUpdateSpy
      },
      orchestrationCaller: {
        address: `orca_session_id:${SESSION}`,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: SESSION,
        sessionId: SESSION,
        workspaceId: 'folder:fw-ops'
      }
    } as unknown as RpcContext

    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid WebhookPause payload for RPC handler test.
      pauseHookMethod.handler({ hookId: 'hook-1', paused: false } as never, webhookNonOwnerCtx)
    ).rejects.toThrow(/external or non-owner/i)
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid WebhookDelete payload for RPC handler test.
      deleteHookMethod.handler({ hookId: 'hook-1' } as never, webhookNonOwnerCtx)
    ).rejects.toThrow(/external or non-owner/i)
    expect(webhookUpdateSpy).not.toHaveBeenCalled()
    expect(RuntimeAutomationController).toBeDefined()
  })

  it('Item G: freezes sole bound App ID on save and stops scheduled delivery if App A is unbound and replaced by App B', async () => {
    const { qualifyLarkAutomationTarget, resolveSavedLarkAutomationTarget } =
      await import('../../shared/automations/lark-results-target')
    const { deliverAutomationToLark } = await import('../lark/lark-proactive-delivery')

    const APP_A = 'cli_aaaaaaaaaaaaaaaa'
    const APP_B = 'cli_bbbbbbbbbbbbbbbb'

    // 1. Saving bare `owner` or `oc_group_1` under sole bound App A freezes to `<APP_A>:...`!
    expect(qualifyLarkAutomationTarget('owner', [APP_A]).normalized).toBe(`${APP_A}:owner`)
    expect(qualifyLarkAutomationTarget('oc_group_1', [APP_A]).normalized).toBe(
      `${APP_A}:oc_group_1`
    )
    // Ambiguous (0 or >1 bound apps) bare target is refused at save time!
    expect(() => qualifyLarkAutomationTarget('owner', [])).toThrow(/no connected Feishu/i)
    expect(() => qualifyLarkAutomationTarget('owner', [APP_A, APP_B])).toThrow(/multiple/i)
    // Unchanged already-saved target is preserved on unrelated edits; new target must qualify.
    expect(resolveSavedLarkAutomationTarget(`${APP_A}:owner`, `${APP_A}:owner`, [APP_B])).toBe(
      `${APP_A}:owner`
    )

    // 2. Unbind App A and bind sole App B -> saved `cli_aaaa...:owner` REFUSES and NEVER leaks to App B!
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const botWithOnlyAppB: Bot = {
      ...BOT,
      larkApps: [{ appId: APP_B, region: 'feishu' }]
    }
    const sendMessageB = vi.fn(async () => ({ messageId: 'om_leaked' }))
    const hostWithAppB = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_B,
          region: 'feishu',
          botId: botWithOnlyAppB.id,
          ownerOpenId: 'ou_person_B',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => ({ sendMessage: sendMessageB })),
      stateStore: {
        findThread: () => null,
        listThreadsForApp: () => [],
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for offline delivery.
    const runtimeWithAppB = {
      bots: { enabled: () => true, list: () => [botWithOnlyAppB] },
      larkHost: hostWithAppB,
      ensureLarkHost: async () => hostWithAppB
    } as unknown as OrcaRuntimeService

    const stopped = await deliverAutomationToLark(
      runtimeWithAppB,
      botWithOnlyAppB,
      `${APP_A}:owner`,
      'Secret report for A',
      'Confidential A Report'
    )
    expect(stopped.ok).toBe(false)
    if (!stopped.ok) {
      expect(stopped.error).toMatch(/no longer bound|not bound/i)
    }
    expect(sendMessageB).not.toHaveBeenCalled()

    // 3. Legacy unqualified `owner` under 0 bound apps or >1 bound apps is refused (never silently rerouted)!
    const botMultiApps: Bot = {
      ...BOT,
      larkApps: [
        { appId: APP_A, region: 'feishu' },
        { appId: APP_B, region: 'feishu' }
      ]
    }
    const ambiguous = await deliverAutomationToLark(
      runtimeWithAppB,
      botMultiApps,
      'owner',
      'Should refuse',
      'Ambiguous Report'
    )
    expect(ambiguous.ok).toBe(false)
    expect(sendMessageB).not.toHaveBeenCalled()

    // 4. Same bound App A offline scheduled delivery succeeds!
    const botWithAppA: Bot = { ...BOT, larkApps: [{ appId: APP_A, region: 'feishu' }] }
    const sendMessageA = vi.fn(async () => ({ messageId: 'om_ok_A' }))
    const hostWithAppA = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_A,
          region: 'feishu',
          botId: botWithAppA.id,
          ownerOpenId: 'ou_owner_A',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => ({ sendMessage: sendMessageA })),
      stateStore: {
        findThread: () => null,
        listThreadsForApp: () => [],
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
    const runtimeWithAppA = {
      bots: { enabled: () => true, list: () => [botWithAppA] },
      larkHost: hostWithAppA,
      ensureLarkHost: async () => hostWithAppA
    } as unknown as OrcaRuntimeService
    const delivered = await deliverAutomationToLark(
      runtimeWithAppA,
      botWithAppA,
      `${APP_A}:owner`,
      'All green',
      'Scheduled A Report'
    )
    expect(delivered.ok).toBe(true)
    expect(sendMessageA).toHaveBeenCalledTimes(1)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
})
