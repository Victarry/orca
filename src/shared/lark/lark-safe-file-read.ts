// Step-by-step no-symlink traversal, O_NOFOLLOW|O_NONBLOCK open, and post-open TOCTOU verification.
import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type LarkSafeFileErrorCode =
  | 'symlink'
  | 'outside_roots'
  | 'sensitive'
  | 'not_found'
  | 'not_file'
  | 'empty'
  | 'too_large'
  | 'io'

export class LarkSafeFileReadError extends Error {
  constructor(
    readonly code: LarkSafeFileErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'LarkSafeFileReadError'
  }
}

const OPEN_NOFOLLOW = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const OPEN_NONBLOCK = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const READ_FLAGS = fsConstants.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK

function errnoCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : ''
}

export function isWithinDirectory(target: string, dir: string): boolean {
  const rel = relative(dir, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function isSensitiveLarkHostPath(realFilePath: string): boolean {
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

function sameFileIdentity(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function relativeSegmentsInside(root: string, target: string): string[] | null {
  const rel = relative(root, target)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    return null
  }
  const parts = rel.split(sep).filter(Boolean)
  if (parts.length === 0 || parts.some((part) => part === '.' || part === '..')) {
    return null
  }
  return parts
}

async function matchAnchoredRoot(
  resolvedPath: string,
  anchoredRoots: readonly string[]
): Promise<{ realRoot: string; segments: string[] } | null> {
  for (const root of anchoredRoots) {
    const absRoot = resolve(root)
    const realRoot = await realpath(absRoot).catch(() => null)
    if (!realRoot) {
      continue
    }
    const segments =
      relativeSegmentsInside(absRoot, resolvedPath) ??
      relativeSegmentsInside(realRoot, resolvedPath)
    if (segments) {
      return { realRoot, segments }
    }
  }
  return null
}

/** Walks every segment under `realRoot` with `lstat`, refusing any symbolic link (intermediate or leaf). */
async function walkNoSymlinkSegments(
  realRoot: string,
  segments: readonly string[],
  rawLabel: string
): Promise<{ leafPath: string; leafStat: Stats }> {
  let current = realRoot
  let lastStat: Stats | undefined
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]!)
    let info: Stats
    try {
      info = await lstat(current)
    } catch (error: unknown) {
      if (errnoCode(error) === 'ENOENT') {
        throw new LarkSafeFileReadError('not_found', `${rawLabel} doesn't exist.`)
      }
      throw new LarkSafeFileReadError('io', `Cannot inspect attachment: ${rawLabel}`)
    }
    if (info.isSymbolicLink()) {
      throw new LarkSafeFileReadError(
        'symlink',
        `Refused to attach or traverse symbolic link: ${rawLabel}`
      )
    }
    const isLeaf = index === segments.length - 1
    if (!isLeaf && !info.isDirectory()) {
      throw new LarkSafeFileReadError(
        'not_file',
        `Attachment parent is not a directory: ${rawLabel}`
      )
    }
    if (isLeaf && !info.isFile()) {
      throw new LarkSafeFileReadError('not_file', `${basename(current)} isn't a regular file.`)
    }
    lastStat = info
  }
  return { leafPath: current, leafStat: lastStat! }
}

async function readHandleBounded(
  handle: Awaited<ReturnType<typeof open>>,
  fileName: string,
  maxBytes: number
): Promise<Buffer> {
  const maxRead = maxBytes + 1
  const chunks: Buffer[] = []
  let total = 0
  while (total < maxRead) {
    const chunkSize = Math.min(64 * 1024, maxRead - total)
    const buf = Buffer.allocUnsafe(chunkSize)
    const { bytesRead } = await handle.read(buf, 0, chunkSize, null)
    if (bytesRead === 0) {
      break
    }
    chunks.push(buf.subarray(0, bytesRead))
    total += bytesRead
  }
  if (total === 0) {
    throw new LarkSafeFileReadError(
      'empty',
      `Attachment "${fileName}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
    )
  }
  if (total > maxBytes) {
    throw new LarkSafeFileReadError(
      'too_large',
      `Attachment "${fileName}" exceeds the 20 MiB Feishu / Lark upload limit.`
    )
  }
  return Buffer.concat(chunks, total)
}

/**
 * Safely reads a local file without following symlinks, anchoring every segment under `anchoredRoots`
 * when `requireAnchored` is true, and re-verifying segments + (dev, ino) identity after open.
 */
export async function readLarkFileWithinAnchoredRoots(input: {
  rawPath: string
  resolvedPath: string
  anchoredRoots?: readonly string[]
  requireAnchored: boolean
  rejectSensitive?: boolean
  maxBytes: number
}): Promise<{ fileName: string; bytes: Buffer }> {
  const { rawPath, resolvedPath, anchoredRoots, requireAnchored, rejectSensitive, maxBytes } = input
  const fileName = basename(resolvedPath) || 'attachment'
  let openTarget = resolvedPath
  let anchor: { realRoot: string; segments: string[] } | null = null

  if (requireAnchored) {
    if (!anchoredRoots || anchoredRoots.length === 0) {
      throw new LarkSafeFileReadError(
        'outside_roots',
        `Refused to attach file without trusted workspace roots: ${rawPath}`
      )
    }
    anchor = await matchAnchoredRoot(resolvedPath, anchoredRoots)
    if (!anchor) {
      throw new LarkSafeFileReadError(
        'outside_roots',
        `Refused to attach file outside allowed trusted workspace/session roots: ${rawPath}`
      )
    }
    const walked = await walkNoSymlinkSegments(anchor.realRoot, anchor.segments, rawPath)
    openTarget = walked.leafPath
    const realFile = await realpath(openTarget).catch(() => null)
    if (!realFile || !isWithinDirectory(realFile, anchor.realRoot)) {
      throw new LarkSafeFileReadError(
        'outside_roots',
        `Refused to attach file outside allowed trusted workspace/session roots: ${rawPath}`
      )
    }
    if (rejectSensitive && isSensitiveLarkHostPath(realFile)) {
      throw new LarkSafeFileReadError(
        'sensitive',
        `Refused to attach sensitive host file from an agent session: ${rawPath}`
      )
    }
  } else {
    let linkInfo: Stats
    try {
      linkInfo = await lstat(resolvedPath)
    } catch (error: unknown) {
      if (errnoCode(error) === 'ENOENT') {
        throw new LarkSafeFileReadError('not_found', `${rawPath} doesn't exist.`)
      }
      throw new LarkSafeFileReadError('io', `Cannot inspect attachment: ${rawPath}`)
    }
    if (linkInfo.isSymbolicLink()) {
      throw new LarkSafeFileReadError('symlink', `Refused to attach symbolic link: ${rawPath}`)
    }
    if (!linkInfo.isFile()) {
      throw new LarkSafeFileReadError('not_file', `${fileName} isn't a regular file.`)
    }
  }

  const handle = await open(openTarget, READ_FLAGS).catch((error: unknown) => {
    const code = errnoCode(error)
    if (code === 'ELOOP') {
      throw new LarkSafeFileReadError('symlink', `Refused to attach symbolic link: ${rawPath}`)
    }
    if (code === 'ENOENT') {
      throw new LarkSafeFileReadError('not_found', `${rawPath} doesn't exist.`)
    }
    throw new LarkSafeFileReadError('io', `Cannot open attachment: ${rawPath}`)
  })
  try {
    const fdStat = await handle.stat()
    if (!fdStat.isFile()) {
      throw new LarkSafeFileReadError('not_file', `${fileName} isn't a regular file.`)
    }
    if (fdStat.size === 0) {
      throw new LarkSafeFileReadError(
        'empty',
        `Attachment "${fileName}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
      )
    }
    if (fdStat.size > maxBytes) {
      throw new LarkSafeFileReadError(
        'too_large',
        `Attachment "${fileName}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    // Post-open TOCTOU verification: ensure no ancestor swapped to a symlink and fd matches the anchored leaf.
    if (anchor) {
      const rewalked = await walkNoSymlinkSegments(anchor.realRoot, anchor.segments, rawPath)
      const postReal = await realpath(rewalked.leafPath).catch(() => null)
      if (
        !postReal ||
        !isWithinDirectory(postReal, anchor.realRoot) ||
        !sameFileIdentity(fdStat, rewalked.leafStat)
      ) {
        throw new LarkSafeFileReadError(
          'symlink',
          `Attachment path changed during open; refusing TOCTOU-modified file: ${rawPath}`
        )
      }
    }
    const bytes = await readHandleBounded(handle, fileName, maxBytes)
    return { fileName, bytes }
  } finally {
    await handle.close()
  }
}
