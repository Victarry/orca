// Anchored, no-symlink-traversal CLI file reader and chunked RPC uploader for Feishu/Lark attachments.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  BOT_TOOLS_TOKEN_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  readInjectedAgentSessionId
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ORCA_AGENT_SESSION_CALLER_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-token-env'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../shared/agent-launch/environment/structured-session-marker'
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import {
  LarkSafeFileReadError,
  readLarkFileWithinAnchoredRoots
} from '../../shared/lark/lark-safe-file-read'
import {
  LARK_CLI_MAX_CHUNK_BYTES,
  LARK_CLI_MAX_FILE_BYTES,
  LARK_CLI_MAX_INLINE_TOTAL_BYTES,
  LARK_CLI_MAX_TOTAL_SEND_BYTES,
  type LarkCliFileInputValue,
  type LarkCliStatusResult,
  type LarkCliUploadChunkResult
} from '../../shared/rpc-contract/bots-lark-cli-params'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { refuseForwardedShell } from '../slack/slack-action-files'

export type CliReadLarkFile = {
  fileName: string
  bytes: Buffer
}

const SAFE_SESSION_SEGMENT = /^[A-Za-z0-9._-]+$/

/** True when the CLI runs inside any Orca agent session or worker terminal (never trusted with arbitrary cwd). */
export function isAgentOrWorkerCliEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return Boolean(
    readInjectedAgentSessionId(env) ||
    env[ORCA_STRUCTURED_SESSION_ENV]?.trim() ||
    env[ORCA_AGENT_SESSION_CALLER_TOKEN_ENV]?.trim() ||
    env[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]?.trim() ||
    env[BOT_TOOLS_TOKEN_ENV]?.trim() ||
    env.ORCA_TERMINAL_HANDLE?.trim() ||
    env.ORCA_AGENT_LAUNCH_TOKEN?.trim()
  )
}

function collectEnvTrustedRoots(
  env: Readonly<Record<string, string | undefined>> = process.env
): string[] {
  const roots = new Set<string>()
  const workspaceRoot = env.ORCA_WORKSPACE_ROOT?.trim()
  if (workspaceRoot) {
    roots.add(workspaceRoot)
  }
  const sessionId = readInjectedAgentSessionId(env)
  const userDataPath = env.ORCA_USER_DATA_PATH?.trim()
  if (sessionId && SAFE_SESSION_SEGMENT.test(sessionId) && userDataPath) {
    roots.add(join(userDataPath, 'chat-scratch', sessionId))
  }
  return [...roots]
}

async function fetchHostAllowedRoots(
  client: HandlerContext['client'],
  callerParams: { callerSessionId?: string; bot?: string },
  timeoutMs?: number
): Promise<string[]> {
  try {
    const status = await client.call<ConnectorLarkResult<LarkCliStatusResult>>(
      'bots.lark.cliStatus',
      callerParams,
      timeoutMs !== undefined ? { timeoutMs } : undefined
    )
    if (status.result.ok && Array.isArray(status.result.value.allowedFileRoots)) {
      return status.result.value.allowedFileRoots.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
      )
    }
  } catch {
    // Fall back to env-derived roots; if none exist, anchored read fails closed.
  }
  return []
}

/** Opens and reads a CLI attachment safely via segment-by-segment no-symlink traversal and O_NOFOLLOW. */
export async function readSafeCliLarkFile(
  cwd: string,
  rawPath: string,
  options: {
    trustedRoots?: readonly string[]
    useEnvRoots?: boolean
    env?: Readonly<Record<string, string | undefined>>
  } = {}
): Promise<CliReadLarkFile> {
  refuseForwardedShell()
  const env = options.env ?? process.env
  const resolvedPath = resolveCallerFilePath(rawPath, cwd)
  const isAgent = isAgentOrWorkerCliEnv(env)
  const envRoots = options.useEnvRoots === false ? [] : collectEnvTrustedRoots(env)
  const anchoredRoots = isAgent
    ? [...new Set([...(options.trustedRoots ?? []), ...envRoots])]
    : undefined

  try {
    return await readLarkFileWithinAnchoredRoots({
      rawPath,
      resolvedPath,
      anchoredRoots,
      requireAnchored: isAgent,
      rejectSensitive: isAgent,
      maxBytes: LARK_CLI_MAX_FILE_BYTES
    })
  } catch (error: unknown) {
    if (error instanceof LarkSafeFileReadError) {
      throw new RuntimeClientError('invalid_argument', error.message)
    }
    throw error
  }
}

/** Reads every attachment safely up front and transfers bytes inline (<=384 KiB) or via chunked RPC. */
export async function prepareCliLarkFileInputs(input: {
  client: HandlerContext['client']
  cwd: string
  rawPaths: readonly string[]
  callerParams: { callerSessionId?: string; bot?: string }
  trustedRoots?: readonly string[]
  timeoutMs?: number
}): Promise<LarkCliFileInputValue[]> {
  if (input.rawPaths.length === 0) {
    return []
  }
  let trustedRoots = input.trustedRoots ? [...input.trustedRoots] : undefined
  let useEnvRoots = !trustedRoots?.length
  if (isAgentOrWorkerCliEnv() && !trustedRoots?.length) {
    const hostRoots = await fetchHostAllowedRoots(input.client, input.callerParams, input.timeoutMs)
    if (hostRoots.length > 0) {
      trustedRoots = hostRoots
      useEnvRoots = false
    }
  }
  const loaded = await Promise.all(
    input.rawPaths.map((rawPath) =>
      readSafeCliLarkFile(
        input.cwd,
        rawPath,
        trustedRoots ? { trustedRoots, useEnvRoots } : undefined
      )
    )
  )
  const totalBytes = loaded.reduce((sum, item) => sum + item.bytes.byteLength, 0)
  if (totalBytes > LARK_CLI_MAX_TOTAL_SEND_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Combined attachments (${totalBytes} bytes) exceed the 20 MiB per-send Feishu / Lark limit.`
    )
  }

  const results: LarkCliFileInputValue[] = []
  let inlineUsedBytes = 0
  for (const file of loaded) {
    if (
      file.bytes.byteLength <= LARK_CLI_MAX_CHUNK_BYTES &&
      inlineUsedBytes + file.bytes.byteLength <= LARK_CLI_MAX_INLINE_TOTAL_BYTES
    ) {
      inlineUsedBytes += file.bytes.byteLength
      results.push({ fileName: file.fileName, contentBase64: file.bytes.toString('base64') })
      continue
    }
    const uploadId = randomUUID()
    for (let offset = 0; offset < file.bytes.byteLength; offset += LARK_CLI_MAX_CHUNK_BYTES) {
      const slice = file.bytes.subarray(offset, offset + LARK_CLI_MAX_CHUNK_BYTES)
      const response = await input.client.call<ConnectorLarkResult<LarkCliUploadChunkResult>>(
        'bots.lark.cliUploadChunk',
        {
          ...input.callerParams,
          uploadId,
          fileName: file.fileName,
          totalBytes: file.bytes.byteLength,
          offset,
          contentBase64: slice.toString('base64')
        },
        input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : undefined
      )
      if (!response.result.ok) {
        throw new RuntimeClientError('lark_command_failed', response.result.error)
      }
    }
    results.push({ fileName: file.fileName, uploadId })
  }
  return results
}
