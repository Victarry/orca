// Anti-forgery registry and AskerImages adapter for Feishu/Lark inbound images already stored in AgentSessionAttachmentStore.
import { stat } from 'node:fs/promises'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import {
  MAX_ASKER_IMAGE_BYTES,
  MAX_ASKER_IMAGES,
  type AskerImages
} from '../external-conversations/connector-asker-images'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'

export const LARK_REMEMBERED_IMAGE_MAX = 500
export const LARK_REMEMBERED_IMAGE_TTL_MS = 60 * 60 * 1_000

const rememberedImages = new Map<string, number>()
const messageImageRefs = new Map<string, { at: number; paths: string[] }>()

function pruneExpired<T>(
  map: Map<string, T>,
  getTimestamp: (value: T) => number,
  cutoff: number
): void {
  for (const [key, value] of map) {
    if (getTimestamp(value) < cutoff) {
      map.delete(key)
    } else {
      break
    }
  }
}

function setBounded<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  getTimestamp: (entry: T) => number,
  now: number,
  maxEntries = LARK_REMEMBERED_IMAGE_MAX,
  ttlMs = LARK_REMEMBERED_IMAGE_TTL_MS
): void {
  pruneExpired(map, getTimestamp, now - ttlMs)
  map.delete(key)
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      break
    }
    map.delete(oldest)
  }
}

/** Records a storeFile() image path created by the Lark inbound downloader. */
export function rememberLarkImage(
  path: string,
  now: number = Date.now(),
  options?: { maxEntries?: number; ttlMs?: number }
): void {
  setBounded(
    rememberedImages,
    path,
    now,
    (at) => at,
    now,
    options?.maxEntries ?? LARK_REMEMBERED_IMAGE_MAX,
    options?.ttlMs ?? LARK_REMEMBERED_IMAGE_TTL_MS
  )
}

export function isRememberedLarkImage(
  path: string,
  now: number = Date.now(),
  ttlMs: number = LARK_REMEMBERED_IMAGE_TTL_MS
): boolean {
  pruneExpired(rememberedImages, (at) => at, now - ttlMs)
  const at = rememberedImages.get(path)
  return at !== undefined && now - at <= ttlMs
}

/** Associates verified storeFile() image paths with an inbound Lark messageRef for turn pickup. */
export function registerLarkMessageImages(
  messageRef: string,
  paths: readonly string[],
  now: number = Date.now(),
  options?: { maxEntries?: number; ttlMs?: number }
): void {
  if (!messageRef || paths.length === 0) {
    return
  }
  const unique = [...new Set(paths)]
  for (const path of unique) {
    rememberLarkImage(path, now, options)
  }
  setBounded(
    messageImageRefs,
    messageRef,
    { at: now, paths: unique },
    (entry) => entry.at,
    now,
    options?.maxEntries ?? LARK_REMEMBERED_IMAGE_MAX,
    options?.ttlMs ?? LARK_REMEMBERED_IMAGE_TTL_MS
  )
}

export function clearRememberedLarkImages(): void {
  rememberedImages.clear()
  messageImageRefs.clear()
}

export type LarkAskerImagesDeps = {
  now?: () => number
  ttlMs?: number
  statFile?: (path: string) => Promise<{ isFile(): boolean; size: number }>
}

/** Resolves verified Lark image paths without re-writing them into AgentSessionAttachmentStore. */
export function larkAskerImages(deps: LarkAskerImagesDeps = {}): AskerImages {
  const nowFn = deps.now ?? Date.now
  const ttlMs = deps.ttlMs ?? LARK_REMEMBERED_IMAGE_TTL_MS
  const statFile = deps.statFile ?? stat

  return async ({ asker, later, agent, signal }) => {
    const now = nowFn()
    pruneExpired(rememberedImages, (at) => at, now - ttlMs)
    pruneExpired(messageImageRefs, (entry) => entry.at, now - ttlMs)

    const askers = [
      ...(asker ? [asker] : []),
      ...(later ?? []).flatMap((next) => (next.asker ? [next.asker] : []))
    ]
    const candidates: string[] = []
    for (const from of askers) {
      const entry = from.messageRef ? messageImageRefs.get(from.messageRef) : undefined
      if (!entry || now - entry.at > ttlMs) {
        continue
      }
      for (const path of entry.paths) {
        candidates.push(path)
      }
    }
    if (candidates.length === 0) {
      return []
    }

    const maxImageBytes =
      agent === 'pi'
        ? Math.min(MAX_ASKER_IMAGE_BYTES, PI_UNSHRUNK_IMAGE_LIMITS.image)
        : MAX_ASKER_IMAGE_BYTES
    let remainingTotalBytes =
      agent === 'pi' ? PI_UNSHRUNK_IMAGE_LIMITS.total : MAX_ASKER_IMAGES * MAX_ASKER_IMAGE_BYTES

    const resolved: string[] = []
    const seen = new Set<string>()
    for (const path of candidates) {
      if (resolved.length >= MAX_ASKER_IMAGES || remainingTotalBytes <= 0 || signal.aborted) {
        break
      }
      if (seen.has(path) || !isRememberedLarkImage(path, now, ttlMs)) {
        continue
      }
      seen.add(path)
      const limit = Math.min(maxImageBytes, remainingTotalBytes)
      try {
        const info = await statFile(path)
        if (!info.isFile() || info.size <= 0 || info.size > limit) {
          continue
        }
        resolved.push(path)
        remainingTotalBytes -= info.size
      } catch {
        // Missing or unreadable attachment: leave the turn running with remaining valid images.
      }
    }
    return resolved
  }
}

export type LarkAskerForImages = ConnectorAsker
