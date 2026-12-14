import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  clearSessionCallerTokensForTests,
  issueSessionCallerToken,
  verifySessionProvenanceTokens
} from '../runtime/agent-session/environment/session-caller-tokens'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { resolveOrchestrationSessionCaller } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { assertAutomationLarkTargetAllowed } from './lark-automation-guard'
import { resolveLarkActorCaller, resolveLarkCliCaller } from './lark-cli-caller'

const readBotTurnMock = vi.hoisted(() => vi.fn())
const structuredHostMock = vi.hoisted(() => vi.fn())
const sessionBotMap = vi.hoisted(() => new Map<string, string>())

vi.mock('../runtime/rpc/methods/orchestration/messaging/bot-recipient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotTurn: readBotTurnMock
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: structuredHostMock
}))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (bots: { list: () => Bot[] }, sessionId: string) => {
    const id = sessionBotMap.get(sessionId)
    return id ? (bots.list().find((entry) => entry.id === id) ?? null) : null
  }
}))

const BOT_SESSION = '55555555-5555-4555-8555-555555555555'
const OTHER_LIVE_SESSION = '66666666-6666-4666-8666-666666666666'
const APP_ID = 'cli_aabbccddeeff0011'

function makeBot(id = 'bot-1', name = 'OpsBot'): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: 'ops-bot',
    folderWorkspaceId: 'folder-1',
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
    updatedAt: 1,
    larkApps: [{ appId: APP_ID, region: 'feishu' }]
  }
}

function makeRuntime(options: {
  bots?: Bot[]
  activeDispatch?: {
    id: string
    creatorSessionId: string
    actsFor: string | null
    launchTokenHash?: string | null
  } | null
  ptyAttestationOk?: boolean
  hasPtyAuthority?: boolean
}): OrcaRuntimeService {
  const bots = options.bots ?? [makeBot()]
  const active = options.activeDispatch ?? null
  const db = {
    getActiveDispatchForIdentity: vi.fn((address: string) =>
      active && address === 'term_worker_1'
        ? {
            id: active.id,
            task_id: 'task_1',
            acts_for: active.actsFor,
            launch_token_hash: active.launchTokenHash ?? null,
            creator_orca_session_id: active.creatorSessionId,
            creator_dispatch_id: null,
            creator_handle: `orca_session_id:${active.creatorSessionId}`
          }
        : null
    ),
    getTask: vi.fn((taskId: string) =>
      active && taskId === 'task_1'
        ? {
            id: 'task_1',
            created_by_terminal_handle: `orca_session_id:${active.creatorSessionId}`,
            created_by_pane_key: null
          }
        : null
    ),
    getActiveDispatchForCreator: vi.fn(() => null),
    hasRecordedStructuredWorkerSession: vi.fn(() => false),
    findStructuredWorkerBySessionId: vi.fn(() => null)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for caller-auth tests.
  return {
    bots: {
      assertEnabled: () => {},
      enabled: () => true,
      list: () => bots
    },
    getOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDispatchAuthority: () =>
      options.hasPtyAuthority ? { handle: 'term_worker_1' } : undefined,
    verifyOrchestrationCompatibilityCaller: () => options.ptyAttestationOk !== false,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    larkHost: {
      listAppStates: async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: bots[0]!.id,
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ],
      stateStore: {
        getThread: () => null,
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    }
  } as unknown as OrcaRuntimeService
}

afterEach(() => {
  vi.clearAllMocks()
  sessionBotMap.clear()
  clearSessionCallerTokensForTests()
})

describe('Item A: host caller auth & fail-closed provenance (#1, #6)', () => {
  it('routes terminal-only workers through lark-automation-guard and rejects non-owner or expired dispatches', async () => {
    const bot = makeBot()
    sessionBotMap.set(BOT_SESSION, bot.id)
    const launchToken = 'launch-secret-abc'
    const launchTokenHash = createHash('sha256').update(launchToken).digest('hex')

    // Non-owner terminal-only worker (no agentSessionId) attempting to create Lark automation -> refused!
    const nonOwnerRuntime = makeRuntime({
      bots: [bot],
      activeDispatch: {
        id: 'ctx_non_owner',
        creatorSessionId: BOT_SESSION,
        actsFor: JSON.stringify([
          {
            kind: 'person',
            source: 'lark',
            userId: 'ou_member_1',
            workspaceId: APP_ID,
            role: 'member',
            messageRef: `lark:${APP_ID}:oc_group_1:om_1`
          }
        ]),
        launchTokenHash
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const workerCtx = {
      runtime: nonOwnerRuntime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_worker_1',
        paneKey: 'pane_worker_1',
        dispatchId: 'ctx_non_owner',
        launchToken
      }
    } as unknown as RpcContext
    await expect(
      assertAutomationLarkTargetAllowed({
        context: workerCtx,
        targetBotId: bot.id,
        larkTarget: `${APP_ID}:owner`
      })
    ).rejects.toThrow(/owner-only|non-owner|cannot create/i)

    // Wrong launch token on terminal-only worker -> refused fail-closed!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const forgedTokenCtx = {
      runtime: nonOwnerRuntime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_worker_1',
        paneKey: 'pane_worker_1',
        dispatchId: 'ctx_non_owner',
        launchToken: 'wrong-token'
      }
    } as unknown as RpcContext
    expect(() => resolveLarkActorCaller(forgedTokenCtx)).toThrow(/launch token/i)
    await expect(
      assertAutomationLarkTargetAllowed({
        context: forgedTokenCtx,
        targetBotId: bot.id,
        larkTarget: `${APP_ID}:owner`
      })
    ).rejects.toThrow(/non-owner, or unverified turn/i)

    // Expired / missing dispatch for a terminal-only worker -> refused fail-closed (never falls back to owner)!
    const expiredRuntime = makeRuntime({ bots: [bot], activeDispatch: null })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const expiredCtx = {
      runtime: expiredRuntime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_worker_1',
        dispatchId: 'ctx_expired_99'
      }
    } as unknown as RpcContext
    expect(() => resolveLarkActorCaller(expiredCtx)).toThrow(
      /no active bot-owned dispatch|refusing to fall back to owner/i
    )
    await expect(
      assertAutomationLarkTargetAllowed({
        context: expiredCtx,
        targetBotId: bot.id,
        larkTarget: `${APP_ID}:owner`
      })
    ).rejects.toThrow(/non-owner, or unverified turn/i)

    // Owner-dispatched terminal-only worker -> passes guard!
    const ownerWorkerRuntime = makeRuntime({
      bots: [bot],
      activeDispatch: {
        id: 'ctx_owner',
        creatorSessionId: BOT_SESSION,
        actsFor: JSON.stringify([
          {
            kind: 'person',
            source: 'lark',
            userId: 'ou_owner',
            workspaceId: APP_ID,
            role: 'owner'
          }
        ]),
        launchTokenHash
      }
    })
    readBotTurnMock.mockResolvedValue({
      turn: { askers: [], typedByOwner: true, automationRun: false, readBack: false },
      conversation: null
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const ownerWorkerCtx = {
      runtime: ownerWorkerRuntime,
      orchestrationCompatibilityEvidence: {
        terminalHandle: 'term_worker_1',
        paneKey: 'pane_worker_1',
        dispatchId: 'ctx_owner',
        launchToken
      }
    } as unknown as RpcContext
    await expect(
      assertAutomationLarkTargetAllowed({
        context: ownerWorkerCtx,
        targetBotId: bot.id,
        larkTarget: `${APP_ID}:owner`
      })
    ).resolves.toBeUndefined()
  })

  it('prevents same-machine session spoofing via host-minted callerToken & spawnToken checks', async () => {
    const validCallerToken = issueSessionCallerToken(OTHER_LIVE_SESSION)
    expect(
      verifySessionProvenanceTokens({
        sessionId: OTHER_LIVE_SESSION,
        callerToken: undefined,
        expectedSpawnToken: 'spawn-live-1'
      })
    ).toMatch(/caller token is missing/i)
    expect(
      verifySessionProvenanceTokens({
        sessionId: OTHER_LIVE_SESSION,
        callerToken: 'forged-token',
        expectedSpawnToken: 'spawn-live-1'
      })
    ).toMatch(/caller token is missing or does not match/i)
    expect(
      verifySessionProvenanceTokens({
        sessionId: OTHER_LIVE_SESSION,
        callerToken: validCallerToken,
        spawnToken: 'wrong-spawn',
        expectedSpawnToken: 'spawn-live-1'
      })
    ).toMatch(/spawn token does not match/i)
    expect(
      verifySessionProvenanceTokens({
        sessionId: OTHER_LIVE_SESSION,
        callerToken: validCallerToken,
        spawnToken: 'spawn-live-1',
        expectedSpawnToken: 'spawn-live-1'
      })
    ).toBeNull()

    // End-to-end through resolveOrchestrationSessionCaller: forged request without OTHER_LIVE_SESSION's callerToken is fenced!
    const record = {
      sessionId: OTHER_LIVE_SESSION,
      providerSessionId: null,
      location: { executionHostId: 'local', wslDistro: null, workspaceId: 'folder-1' },
      lease: {
        claimStatus: 'live' as const,
        unreconciled: false,
        handoffStage: null,
        ownerProcess: { spawnToken: 'spawn-live-1', pid: process.pid }
      }
    }
    structuredHostMock.mockReturnValue({
      deps: {
        store: {
          listConversations: () => [record],
          getConversation: (id: string) => (id === OTHER_LIVE_SESSION ? record : null),
          requireWritableRecord: () => record
        }
      }
    })
    const runtime = makeRuntime({})
    await expect(
      resolveOrchestrationSessionCaller(
        runtime,
        {
          id: 'req-spoof',
          authToken: 'test-auth',
          method: 'bots.lark.cliRead',
          params: { callerSessionId: OTHER_LIVE_SESSION, target: 'oc_1' },
          orchestrationCompatibilityEvidence: { agentSessionId: OTHER_LIVE_SESSION }
        },
        undefined,
        undefined
      )
    ).rejects.toThrow(/caller token is missing/i)

    // With valid host-minted callerToken + dispatchId, resolution succeeds and preserves dispatchId & botToolsToken.
    const resolved = await resolveOrchestrationSessionCaller(
      runtime,
      {
        id: 'req-valid',
        authToken: 'test-auth',
        method: 'bots.lark.cliRead',
        params: { callerSessionId: OTHER_LIVE_SESSION, target: 'oc_1' },
        orchestrationCompatibilityEvidence: {
          agentSessionId: OTHER_LIVE_SESSION,
          callerToken: validCallerToken,
          spawnToken: 'spawn-live-1',
          dispatchId: 'ctx_77',
          botToolsToken: 'bt_77'
        }
      },
      undefined,
      undefined
    )
    expect(resolved.caller?.kind).toBeUndefined()
    expect(
      resolved.caller && resolved.caller.kind === undefined ? resolved.caller.sessionId : null
    ).toBe(OTHER_LIVE_SESSION)
    expect(resolved.request.orchestrationCompatibilityEvidence).toEqual({
      agentSessionId: OTHER_LIVE_SESSION,
      botToolsToken: 'bt_77',
      dispatchId: 'ctx_77'
    })
  })

  it('allows pure human local & paired owner CLI while rejecting any unverified agent clues fail-closed', async () => {
    const bot = makeBot()
    const runtime = makeRuntime({ bots: [bot] })
    const host = runtime.larkHost
    if (!host) {
      throw new Error('expected larkHost stub')
    }

    // Pure human local CLI (no agent/terminal/dispatch clues) -> owner.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const localOwnerCtx = { runtime } as unknown as RpcContext
    expect(resolveLarkActorCaller(localOwnerCtx)).toEqual({ kind: 'owner' })
    await expect(resolveLarkCliCaller(localOwnerCtx, host, {})).resolves.toEqual({
      kind: 'owner',
      bot
    })

    // Pure paired human owner CLI (pairedDeviceId set, no agent clues) -> owner.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const pairedOwnerCtx = {
      runtime,
      pairedDeviceId: 'dev_macbook_owner',
      callerScope: { kind: 'runtime-paired' }
    } as unknown as RpcContext
    expect(resolveLarkActorCaller(pairedOwnerCtx)).toEqual({ kind: 'owner' })
    await expect(resolveLarkCliCaller(pairedOwnerCtx, host, {})).resolves.toEqual({
      kind: 'owner',
      bot
    })

    // Paired request carrying any agent clue -> refused fail-closed.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const pairedWithSessionCtx = {
      runtime,
      pairedDeviceId: 'dev_macbook_owner',
      orchestrationCompatibilityEvidence: { agentSessionId: BOT_SESSION }
    } as unknown as RpcContext
    expect(() => resolveLarkActorCaller(pairedWithSessionCtx)).toThrow(
      /Cannot verify agent session identity/i
    )

    // Unverified structuredSession marker without verified orchestrationCaller -> refused fail-closed.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const unverifiedAgentCtx = {
      runtime,
      orchestrationCompatibilityEvidence: { structuredSession: true }
    } as unknown as RpcContext
    expect(() => resolveLarkActorCaller(unverifiedAgentCtx)).toThrow(/refusing unverified caller/i)
  })
})
