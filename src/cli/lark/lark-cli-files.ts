// TOCTOU-safe, symlink-rejecting CLI file reader and chunked RPC uploader for Feishu/Lark attachments.
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import {
  LARK_CLI_MAX_CHUNK_BYTES,
  LARK_CLI_MAX_FILE_BYTES,
  LARK_CLI_MAX_INLINE_TOTAL_BYTES,
  type LarkCliFileInputValue,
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

function isWithinDirectory(target: string, dir: string): boolean {
  const rel = relative(dir, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function isSensitiveAgentPath(realFilePath: string): boolean {
  const normalized = realFilePath.replace(/\\/g, '/')
  if (normalized.endsWith('.enc')) {
    return true
  }
  const lower = normalized.toLowerCase()
  if (lower.startsWith('/etc/') || lower.startsWith('/private/etc/')) {
    return true
  }
  const home = homedir().replace(/\\/g, '/')
  const sensitiveDirs = [`${home}/.ssh`, `${home}/.gnupg`, `${home}/.aws`]
  return sensitiveDirs.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`))
}

function isAllowedOrcaAttachmentOrScratchPath(realFilePath: string): boolean {
  const normalized = realFilePath.replace(/\\/g, '/')
  return normalized.includes('/chat-scratch/') || normalized.includes('/agent-session-attachments/')
}

/** Opens and reads a CLI attachment safely without following symlinks and using one FileHandle. */
export async function readSafeCliLarkFile(cwd: string, rawPath: string): Promise<CliReadLarkFile> {
  refuseForwardedShell()
  const resolvedPath = resolveCallerFilePath(rawPath, cwd)
  let linkInfo
  try {
    linkInfo = await lstat(resolvedPath)
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    throw new RuntimeClientError(
      'invalid_argument',
      code === 'ENOENT' ? `${rawPath} doesn't exist.` : `Cannot inspect attachment: ${rawPath}`
    )
  }
  if (linkInfo.isSymbolicLink()) {
    throw new RuntimeClientError('invalid_argument', `Refused to attach symbolic link: ${rawPath}`)
  }
  if (!linkInfo.isFile()) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${basename(resolvedPath)} isn't a regular file.`
    )
  }
  const realFile = await realpath(resolvedPath).catch(() => {
    throw new RuntimeClientError('invalid_argument', `Cannot resolve attachment path: ${rawPath}`)
  })
  // Inside an agent session, block sensitive host paths and out-of-workspace traversal before reading.
  if (readInjectedAgentSessionId()) {
    if (isSensitiveAgentPath(realFile)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Refused to attach sensitive host file from an agent session: ${rawPath}`
      )
    }
    const realCwd = await realpath(resolve(cwd)).catch(() => resolve(cwd))
    const inCwd = isWithinDirectory(realFile, realCwd)
    const inOrcaManagedDir = isAllowedOrcaAttachmentOrScratchPath(realFile)
    if (!inCwd && !inOrcaManagedDir) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Refused to attach file outside the workspace (${realCwd.split(sep).pop() || realCwd}): ${rawPath}`
      )
    }
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(realFile, openFlags).catch((error: unknown) => {
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    if (code === 'ELOOP') {
      throw new RuntimeClientError(
        'invalid_argument',
        `Refused to attach symbolic link: ${rawPath}`
      )
    }
    throw new RuntimeClientError('invalid_argument', `Cannot open attachment: ${rawPath}`)
  })
  try {
    const fdStat = await handle.stat()
    const fileName = basename(resolvedPath) || 'attachment'
    if (!fdStat.isFile()) {
      throw new RuntimeClientError('invalid_argument', `${fileName} isn't a regular file.`)
    }
    if (fdStat.size === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Attachment "${fileName}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
      )
    }
    if (fdStat.size > LARK_CLI_MAX_FILE_BYTES) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Attachment "${fileName}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    const maxRead = LARK_CLI_MAX_FILE_BYTES + 1
    const chunks: Buffer[] = []
    let total = 0
    while (total < maxRead) {
      const len = Math.min(64 * 1024, maxRead - total)
      const buf = Buffer.allocUnsafe(len)
      const { bytesRead } = await handle.read(buf, 0, len, null)
      if (bytesRead === 0) {
        break
      }
      chunks.push(buf.subarray(0, bytesRead))
      total += bytesRead
    }
    if (total === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Attachment "${fileName}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
      )
    }
    if (total > LARK_CLI_MAX_FILE_BYTES) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Attachment "${fileName}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    return { fileName, bytes: Buffer.concat(chunks, total) }
  } finally {
    await handle.close()
  }
}

/** Reads every attachment safely up front and transfers bytes inline (<=384 KiB) or via chunked RPC. */
export async function prepareCliLarkFileInputs(input: {
  client: HandlerContext['client']
  cwd: string
  rawPaths: readonly string[]
  callerParams: { callerSessionId?: string; bot?: string }
  timeoutMs?: number
}): Promise<LarkCliFileInputValue[]> {
  if (input.rawPaths.length === 0) {
    return []
  }
  const loaded = await Promise.all(
    input.rawPaths.map((rawPath) => readSafeCliLarkFile(input.cwd, rawPath))
  )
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
