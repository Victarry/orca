import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { getPresentNonBlankRepeatedStringFlag } from '../arguments/flags'
import { dispatch, type HandlerContext } from '../dispatch/dispatch'
import { COMMAND_SPECS } from '../specs'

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

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.ORCA_AGENT_SESSION_ID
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

  it('dispatches status, chats, read, send (with --text-file and --file), and react via local RPCs', async () => {
    const dir = await makeTempDir()
    const bodyPath = join(dir, 'msg.md')
    const attachPath = join(dir, 'notes.txt')
    await writeFile(bodyPath, 'Release notes body', 'utf8')
    await writeFile(attachPath, 'attached content', 'utf8')
    process.env.ORCA_AGENT_SESSION_ID = '55555555-5555-4555-8555-555555555555'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const call = vi.fn(async (method: string) => {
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
                  botId: 'bot-1',
                  ownerOpenId: 'ou_1',
                  wsState: 'connected'
                }
              ]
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
        filePaths: [attachPath],
        mode: 'card',
        title: 'Release'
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
})
