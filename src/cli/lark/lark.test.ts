import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LARK_CLI_MAX_CHUNK_BYTES } from '../../shared/rpc-contract/bots-lark-cli-params'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { getPresentNonBlankRepeatedStringFlag } from '../arguments/flags'
import { formatCommandHelp } from '../discovery/help'
import { dispatch, type HandlerContext } from '../dispatch/dispatch'
import { COMMAND_SPECS } from '../specs'
import { LARK_COMMAND_SPECS } from '../specs/lark'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) =>
  spec.aliases ? [spec.path, ...spec.aliases] : [spec.path]
)

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-cli-lark-'))
  tempDirs.push(dir)
  return dir
}

function parseLark(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

const AGENT_ENV_KEYS = [
  'ORCA_AGENT_SESSION_ID',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_AGENT_SESSION_CALLER_TOKEN',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_WORKSPACE_ROOT',
  'ORCA_USER_DATA_PATH'
] as const

const savedEnv = new Map<string, string | undefined>()

beforeEach(() => {
  savedEnv.clear()
  for (const key of AGENT_ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const key of AGENT_ENV_KEYS) {
    const prev = savedEnv.get(key)
    if (prev === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prev
    }
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('orca lark CLI specs and dispatch', () => {
  it('parses boolean --card/--plain, repeatable --file, and positional args across all 5 subcommands', () => {
    const sendParsed = parseLark([
      'lark',
      'send',
      'owner',
      '--text',
      'hello',
      '--plain',
      '--file',
      'a.png',
      '--file',
      'b.pdf',
      '--title',
      'Summary',
      '--reply-to',
      'om_1',
      '--app',
      'cli_aabbccddeeff0011',
      '--bot',
      'ops'
    ])
    expect(sendParsed.commandPath).toEqual(['lark', 'send'])
    expect(sendParsed.flags.get('target')).toBe('owner')
    expect(sendParsed.flags.get('plain')).toBe(true)
    expect(getPresentNonBlankRepeatedStringFlag(sendParsed.flags, 'file')).toEqual([
      'a.png',
      'b.pdf'
    ])

    const reactParsed = parseLark(['lark', 'react', 'om_99', ':thumbsup:', '--json'])
    expect(reactParsed.commandPath).toEqual(['lark', 'react'])
    expect(reactParsed.flags.get('message-id')).toBe('om_99')
    expect(reactParsed.flags.get('emoji')).toBe(':thumbsup:')

    const readParsed = parseLark(['lark', 'read', 'oc_123', '--limit', '15'])
    expect(readParsed.flags.get('target')).toBe('oc_123')
    expect(readParsed.flags.get('limit')).toBe('15')
  })

  it('renders Feishu/Lark-specific --help descriptions instead of unrelated global flag descriptions', () => {
    const sendSpec = LARK_COMMAND_SPECS.find((s) => s.path.join(' ') === 'lark send')!
    const sendHelp = formatCommandHelp(sendSpec)
    expect(sendHelp).toContain('Feishu / Lark App ID')
    expect(sendHelp).toContain('Optional heading prepended to the message or card')
    expect(sendHelp).toContain('Local file or image attachment')
    expect(sendHelp).toContain('Reply directly to a specific message ID')
    expect(sendHelp).not.toContain('bundle ID, or pid:N')
    expect(sendHelp).not.toContain('Custom title for the terminal tab')

    const readSpec = LARK_COMMAND_SPECS.find((s) => s.path.join(' ') === 'lark read')!
    const readHelp = formatCommandHelp(readSpec)
    expect(readHelp).toContain('Feishu / Lark App ID')
    expect(readHelp).toContain('ByCreateTimeDesc')
    expect(readHelp).not.toContain('bundle ID, or pid:N')
  })

  it('dispatches status, send (inline bytes for small files, chunked upload for large files), and react', async () => {
    const dir = await makeTempDir()
    const bodyPath = join(dir, 'msg.md')
    const attachPath = join(dir, 'notes.txt')
    const largePath = join(dir, 'large.bin')
    await writeFile(bodyPath, 'Release notes body', 'utf8')
    await writeFile(attachPath, 'attached content', 'utf8')
    await writeFile(largePath, Buffer.alloc(LARK_CLI_MAX_CHUNK_BYTES + 128, 0x41))
    process.env.ORCA_AGENT_SESSION_ID = '55555555-5555-4555-8555-555555555555'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'bots.lark.cliStatus') {
        return {
          id: '1',
          ok: true as const,
          result: {
            ok: true,
            value: {
              bot: { id: 'bot-1', name: 'OpsBot' },
              apps: [
                {
                  appId: 'cli_aabbccddeeff0011',
                  region: 'feishu',
                  ownerOpenId: 'ou_1',
                  wsState: 'connected',
                  autoReplyChatIds: ['oc_alerts'],
                  pendingPairing: false
                }
              ],
              allowedFileRoots: [dir]
            }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      if (method === 'bots.lark.cliChats') {
        return {
          id: '1b',
          ok: true as const,
          result: {
            ok: true,
            value: {
              bot: 'OpsBot',
              owners: [],
              chats: [
                {
                  appId: 'cli_aabbccddeeff0011',
                  chatId: 'oc_alerts',
                  name: 'Alerts',
                  ref: 'lark:cli_aabbccddeeff0011:oc_alerts',
                  autoReply: true
                },
                {
                  appId: 'cli_aabbccddeeff0011',
                  chatId: 'oc_general',
                  name: 'General',
                  ref: 'lark:cli_aabbccddeeff0011:oc_general',
                  autoReply: false
                }
              ],
              threads: []
            }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      if (method === 'bots.lark.cliUploadChunk') {
        return {
          id: 'u',
          ok: true as const,
          result: {
            ok: true,
            value: {
              uploadId: String(params?.uploadId ?? 'u1'),
              receivedBytes: Number(params?.offset ?? 0) + 1,
              complete: true
            }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      if (method === 'bots.lark.cliSend') {
        return {
          id: '2',
          ok: true as const,
          result: {
            ok: true,
            value: {
              appId: 'cli_aabbccddeeff0011',
              target: 'owner (ou_1)',
              receiveIdType: 'open_id',
              receiveId: 'ou_1',
              messageIds: ['om_1', 'om_2'],
              uploadedFiles: [
                { fileName: 'notes.txt', kind: 'file', key: 'file_1', messageId: 'om_2' }
              ]
            }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      if (method === 'bots.lark.cliReact') {
        return {
          id: '3',
          ok: true as const,
          result: {
            ok: true,
            value: {
              appId: 'cli_aabbccddeeff0011',
              messageId: 'om_99',
              emojiType: 'THUMBSUP',
              reactionId: 'r_1'
            }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handlers only invoke client.call.
    const client = { call } as unknown as HandlerContext['client']

    await dispatch(['lark', 'status'], { client, cwd: dir, json: false, flags: new Map() })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('cli_aabbccddeeff0011'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining('autoReply=oc_alerts'))

    log.mockClear()
    await dispatch(['lark', 'chats'], { client, cwd: dir, json: false, flags: new Map() })
    const chatsOut = String(log.mock.calls[0]?.[0] ?? '')
    expect(chatsOut).toContain('oc_alerts')
    expect(chatsOut).toContain('[auto-reply]')
    expect(chatsOut).toContain('oc_general')

    log.mockClear()
    await dispatch(['lark', 'chats'], { client, cwd: dir, json: true, flags: new Map() })
    const chatsJson = JSON.parse(String(log.mock.calls[0]?.[0] ?? '{}'))
    const chatsPayload = chatsJson.result ?? chatsJson
    expect(chatsPayload.chats).toEqual([
      expect.objectContaining({ chatId: 'oc_alerts', autoReply: true }),
      expect.objectContaining({ chatId: 'oc_general', autoReply: false })
    ])

    // Read-only CLI boundary: no subcommand exists to mutate autoReplyChatIds.
    expect(LARK_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'lark status',
      'lark chats',
      'lark read',
      'lark send',
      'lark react'
    ])

    // Small file transfers inline bytes (no host filePaths sent over RPC).
    await dispatch(['lark', 'send'], {
      client,
      cwd: dir,
      json: false,
      flags: new Map<string, string | boolean>([
        ['target', 'owner'],
        ['text-file', 'msg.md'],
        ['file', 'notes.txt'],
        ['title', 'Release']
      ])
    })
    expect(call).toHaveBeenCalledWith(
      'bots.lark.cliSend',
      expect.objectContaining({
        callerSessionId: '55555555-5555-4555-8555-555555555555',
        target: 'owner',
        text: 'Release notes body',
        files: [
          {
            fileName: 'notes.txt',
            contentBase64: Buffer.from('attached content', 'utf8').toString('base64')
          }
        ],
        mode: 'card',
        title: 'Release'
      })
    )
    const sentPayload = call.mock.calls.find(([m]) => m === 'bots.lark.cliSend')?.[1]
    expect(sentPayload).not.toHaveProperty('filePaths')

    // Large file (>384 KiB) chunks over bots.lark.cliUploadChunk and sends uploadId reference.
    call.mockClear()
    await dispatch(['lark', 'send'], {
      client,
      cwd: dir,
      json: false,
      flags: new Map<string, string | boolean>([
        ['target', 'owner'],
        ['file', 'large.bin']
      ])
    })
    const chunkCalls = call.mock.calls.filter(([m]) => m === 'bots.lark.cliUploadChunk')
    expect(chunkCalls).toHaveLength(2)
    expect(call).toHaveBeenLastCalledWith(
      'bots.lark.cliSend',
      expect.objectContaining({
        files: [expect.objectContaining({ fileName: 'large.bin', uploadId: expect.any(String) })]
      })
    )

    await dispatch(['lark', 'react'], {
      client,
      cwd: dir,
      json: false,
      flags: new Map<string, string | boolean>([
        ['message-id', 'om_99'],
        ['emoji', ':thumbsup:']
      ])
    })
    expect(call).toHaveBeenCalledWith(
      'bots.lark.cliReact',
      expect.objectContaining({ messageId: 'om_99', emoji: ':thumbsup:' })
    )

    // Rejects passing both --card and --plain.
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['text', 'hi'],
          ['card', true],
          ['plain', true]
        ])
      })
    ).rejects.toThrow(/either --card or --plain/i)
  })

  it('rejects symlink attachments, empty 0-byte files, and out-of-workspace files in agent sessions', async () => {
    const dir = await makeTempDir()
    const outsideDir = await makeTempDir()
    const secretFile = join(outsideDir, 'secret.txt')
    const linkInWorkspace = join(dir, 'sneaky.txt')
    const emptyFile = join(dir, 'empty.txt')
    await writeFile(secretFile, 'top secret', 'utf8')
    await symlink(secretFile, linkInWorkspace)
    await writeFile(emptyFile, Buffer.alloc(0))

    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handlers only invoke client.call.
    const client = { call } as unknown as HandlerContext['client']

    // Symlink rejected even for human owner CLI.
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['file', 'sneaky.txt']
        ])
      })
    ).rejects.toThrow(/symbolic link/i)

    // 0-byte empty file rejected before any RPC call.
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['file', 'empty.txt']
        ])
      })
    ).rejects.toThrow(/empty \(0 bytes\)/i)

    // Non-workspace arbitrary cwd rejected when running inside an agent session without trusted roots.
    process.env.ORCA_AGENT_SESSION_ID = '55555555-5555-4555-8555-555555555555'
    const inCwdFile = join(dir, 'cwd-only.txt')
    await writeFile(inCwdFile, 'hello', 'utf8')
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['file', 'cwd-only.txt']
        ])
      })
    ).rejects.toThrow(/without trusted workspace roots/i)

    // Out-of-workspace path and intermediate ancestor symlink rejected when anchored to workspace root.
    process.env.ORCA_WORKSPACE_ROOT = dir
    const nestedDir = join(outsideDir, 'nested')
    await mkdir(nestedDir, { recursive: true })
    await writeFile(join(nestedDir, 'escape.txt'), 'escape', 'utf8')
    await symlink(nestedDir, join(dir, 'linked-ancestor'))
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['file', secretFile]
        ])
      })
    ).rejects.toThrow(/outside allowed trusted workspace/i)
    await expect(
      dispatch(['lark', 'send'], {
        client,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['file', join('linked-ancestor', 'escape.txt')]
        ])
      })
    ).rejects.toThrow(/symbolic link/i)
    // Only cliStatus root discovery (when ORCA_WORKSPACE_ROOT isn't bypassed) was called, never cliSend/cliUploadChunk.
    expect(call.mock.calls.some(([m]) => m === 'bots.lark.cliSend')).toBe(false)
    expect(call.mock.calls.some(([m]) => m === 'bots.lark.cliUploadChunk')).toBe(false)
  })
})
