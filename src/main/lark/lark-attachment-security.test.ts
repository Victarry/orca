import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { readLarkFileWithinAnchoredRoots } from '../../shared/lark/lark-safe-file-read'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { resolveBotAllowedFileRoots } from './lark-bot-file-roots'
import { LARK_CLI_RPC_METHODS } from './lark-cli-rpc'
import type { LarkHostService } from './lark-host-service'

const readBotTurnMock = vi.hoisted(() => vi.fn())
const sessionBotMap = vi.hoisted(() => new Map<string, string>())
const attachmentStoreMock = vi.hoisted(() => vi.fn())

vi.mock('../runtime/rpc/methods/orchestration/messaging/bot-recipient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotTurn: readBotTurnMock
}))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (bots: { list: () => Bot[] }, sessionId: string) => {
    const id = sessionBotMap.get(sessionId)
    return id ? (bots.list().find((entry) => entry.id === id) ?? null) : null
  }
}))
vi.mock('../native-chat/agent-session-attachments/agent-session-attachment-store-registry', () => ({
  getAgentSessionAttachmentStore: attachmentStoreMock
}))

const BOT_SESSION = '55555555-5555-4555-8555-555555555555'
const OTHER_SESSION = '99999999-9999-4999-8999-999999999999'
const APP_ID = 'cli_aabbccddeeff0011'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-lark-attach-sec-'))
  tempDirs.push(dir)
  return dir
}

async function callCli<T>(method: string, params: unknown, ctx: RpcContext): Promise<T> {
  const def = LARK_CLI_RPC_METHODS.find((m) => m.name === method)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invokes registered RPC handler.
  return (await def.handler(params as never, ctx)) as T
}

afterEach(async () => {
  vi.clearAllMocks()
  sessionBotMap.clear()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Item D: attachment authorization off raw host path strings (#5)', () => {
  it('never adds profile-wide agent-session-attachments root to resolveBotAllowedFileRoots', async () => {
    const root = await makeTempDir()
    const botHome = join(root, 'bot-home')
    const userData = join(root, 'user-data')
    const sharedAttachments = join(userData, 'agent-session-attachments')
    await mkdir(botHome, { recursive: true })
    await mkdir(sharedAttachments, { recursive: true })
    attachmentStoreMock.mockReturnValue({
      rootDir: sharedAttachments,
      whenWritten: async () => {},
      claimingSessions: async () => []
    })

    const bot: Bot = {
      id: 'bot-1',
      name: 'OpsBot',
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
    const runtime = {
      listFolderWorkspaces: () => [{ id: 'folder-1', folderPath: botHome }],
      listRepos: () => []
    } as unknown as OrcaRuntimeService

    const roots = resolveBotAllowedFileRoots(runtime, bot, BOT_SESSION, BOT_SESSION)
    expect(roots).toContain(botHome)
    expect(roots.some((entry) => entry.includes('agent-session-attachments'))).toBe(false)
  })

  it('rejects raw host filePaths on agent RPC cliSend/cliReply and enforces session ownership on sessionAttachmentId', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const root = await makeTempDir()
    const botHome = join(root, 'bot-home')
    const attachRoot = join(root, 'agent-session-attachments')
    await mkdir(botHome, { recursive: true })
    await mkdir(join(attachRoot, 'att_own'), { recursive: true })
    await mkdir(join(attachRoot, 'att_other'), { recursive: true })
    const workspaceFile = join(botHome, 'notes.txt')
    const ownAttachFile = join(attachRoot, 'att_own', 'report.txt')
    const otherAttachFile = join(attachRoot, 'att_other', 'secret.txt')
    await writeFile(workspaceFile, 'workspace file', 'utf8')
    await writeFile(ownAttachFile, 'own session attachment', 'utf8')
    await writeFile(otherAttachFile, 'other session secret', 'utf8')

    attachmentStoreMock.mockReturnValue({
      rootDir: attachRoot,
      whenWritten: async () => {},
      claimingSessions: async (candidatePath: string) =>
        candidatePath === ownAttachFile ? [BOT_SESSION] : [OTHER_SESSION]
    })

    const bot: Bot = {
      id: 'bot-1',
      name: 'OpsBot',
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
    sessionBotMap.set(BOT_SESSION, bot.id)
    readBotTurnMock.mockResolvedValue({
      turn: { askers: [], typedByOwner: true, automationRun: false, readBack: false },
      conversation: null
    })

    const client = {
      uploadFile: vi.fn(async () => ({ fileKey: 'file_key_ok' })),
      sendMessage: vi.fn(async () => ({ messageId: 'om_sent_1' })),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by cliSend/cliReply.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: bot.id,
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore: {
        findThread: () => null,
        listThreadsForApp: () => [],
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    } as unknown as LarkHostService

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const agentCtx = {
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        getUserDataPath: () => root,
        listWorktrees: () => [{ id: 'folder-1', path: botHome }],
        larkHost: host,
        ensureLarkHost: async () => host,
        getOrchestrationDb: () => null,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      },
      orchestrationCaller: {
        sessionId: BOT_SESSION,
        orcaSessionId: BOT_SESSION,
        address: `orca_session_id:${BOT_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-bot',
        workspaceId: 'folder-1'
      }
    } as unknown as RpcContext

    // 1. Agent RPC with raw host filePaths (even inside workspace OR pointing to other session's attachment) -> REFUSED!
    for (const rawPath of [workspaceFile, otherAttachFile]) {
      const denied = await callCli<{ ok: boolean; error?: string }>(
        'bots.lark.cliSend',
        { callerSessionId: BOT_SESSION, target: 'owner', filePaths: [rawPath] },
        agentCtx
      )
      expect(denied.ok).toBe(false)
      expect(denied.error).toMatch(/raw host filePaths|raw host file paths/i)
    }
    const deniedReply = await callCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliReply',
      {
        callerSessionId: BOT_SESSION,
        replyTicket: 'ticket-1',
        replyId: 'reply-1',
        filePaths: [otherAttachFile]
      },
      agentCtx
    )
    expect(deniedReply.ok).toBe(false)
    expect(deniedReply.error).toMatch(/raw host filePaths|raw host file paths/i)
    expect(client.uploadFile).not.toHaveBeenCalled()

    // 2. sessionAttachmentId belonging to ANOTHER session in same profile -> REFUSED!
    const otherSessionAtt = await callCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliSend',
      {
        callerSessionId: BOT_SESSION,
        target: 'owner',
        files: [{ fileName: 'secret.txt', sessionAttachmentId: 'att_other' }]
      },
      agentCtx
    )
    expect(otherSessionAtt.ok).toBe(false)
    expect(otherSessionAtt.error).toMatch(/does not belong to this agent session/i)
    expect(client.uploadFile).not.toHaveBeenCalled()

    // 3. sessionAttachmentId owned by THIS session -> ALLOWED!
    const ownSessionAtt = await callCli<{ ok: boolean; value?: { messageIds: string[] } }>(
      'bots.lark.cliSend',
      {
        callerSessionId: BOT_SESSION,
        target: 'owner',
        files: [{ fileName: 'report.txt', sessionAttachmentId: 'att_own' }]
      },
      agentCtx
    )
    expect(ownSessionAtt.ok).toBe(true)
    expect(client.uploadFile).toHaveBeenCalledTimes(1)
  })

  it('rejects intermediate ancestor symlinks, leaf symlinks, and missing anchors in readLarkFileWithinAnchoredRoots', async () => {
    const root = await makeTempDir()
    const workspace = join(root, 'workspace')
    const outside = join(root, 'outside')
    await mkdir(join(workspace, 'nested'), { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(workspace, 'nested', 'ok.txt'), 'safe bytes', 'utf8')
    await writeFile(join(outside, 'secret.txt'), 'outside secret', 'utf8')
    await symlink(outside, join(workspace, 'ancestor-link'))
    await symlink(join(outside, 'secret.txt'), join(workspace, 'leaf-link.txt'))

    // Legitimate nested file inside anchored root -> reads bytes cleanly.
    const ok = await readLarkFileWithinAnchoredRoots({
      rawPath: 'nested/ok.txt',
      resolvedPath: join(workspace, 'nested', 'ok.txt'),
      anchoredRoots: [workspace],
      requireAnchored: true,
      rejectSensitive: true,
      maxBytes: 1024
    })
    expect(ok.bytes.toString('utf8')).toBe('safe bytes')

    // Intermediate ancestor symlink -> rejected!
    await expect(
      readLarkFileWithinAnchoredRoots({
        rawPath: 'ancestor-link/secret.txt',
        resolvedPath: join(workspace, 'ancestor-link', 'secret.txt'),
        anchoredRoots: [workspace],
        requireAnchored: true,
        rejectSensitive: true,
        maxBytes: 1024
      })
    ).rejects.toThrow(/symbolic link/i)

    // Leaf symlink -> rejected!
    await expect(
      readLarkFileWithinAnchoredRoots({
        rawPath: 'leaf-link.txt',
        resolvedPath: join(workspace, 'leaf-link.txt'),
        anchoredRoots: [workspace],
        requireAnchored: true,
        rejectSensitive: true,
        maxBytes: 1024
      })
    ).rejects.toThrow(/symbolic link/i)

    // Missing trusted roots when requireAnchored=true -> rejected!
    await expect(
      readLarkFileWithinAnchoredRoots({
        rawPath: 'nested/ok.txt',
        resolvedPath: join(workspace, 'nested', 'ok.txt'),
        anchoredRoots: [],
        requireAnchored: true,
        rejectSensitive: true,
        maxBytes: 1024
      })
    ).rejects.toThrow(/without trusted workspace roots/i)
  })
})
