// Host-minted per-session caller proof tokens so a same-host process cannot spoof another live session.
import { randomBytes, timingSafeEqual } from 'node:crypto'

const MAX_TRACKED_SESSIONS = 4_096
const MAX_TOKENS_PER_SESSION = 4

const issuedTokensBySession = new Map<string, string[]>()

function safeTokenEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

/** Issues and binds a fresh secret caller token to `sessionId` for child and command environments. */
export function issueSessionCallerToken(sessionId: string): string {
  const token = randomBytes(32).toString('base64url')
  const existing = issuedTokensBySession.get(sessionId)
  if (existing) {
    // Refresh insertion order so active sessions stay retained under bounded LRU eviction.
    issuedTokensBySession.delete(sessionId)
    const next = [...existing.slice(-(MAX_TOKENS_PER_SESSION - 1)), token]
    issuedTokensBySession.set(sessionId, next)
    return token
  }
  while (issuedTokensBySession.size >= MAX_TRACKED_SESSIONS) {
    const oldest = issuedTokensBySession.keys().next().value
    if (oldest === undefined) {
      break
    }
    issuedTokensBySession.delete(oldest)
  }
  issuedTokensBySession.set(sessionId, [token])
  return token
}

/**
 * Verifies a caller token against host-minted session bindings.
 * When this host minted a token for `sessionId`, the caller MUST present a matching token.
 * When no token was minted for `sessionId` (e.g. restored pre-token session or unit stub), any forged
 * non-empty token is refused while an absent token is allowed.
 */
export function verifySessionCallerToken(sessionId: string, token: string | undefined): boolean {
  const issued = issuedTokensBySession.get(sessionId)
  if (!issued || issued.length === 0) {
    return token === undefined
  }
  if (!token) {
    return false
  }
  return issued.some((expected) => safeTokenEqual(token, expected))
}

/** Verifies optional spawnToken against live/reserved lease and host-minted session callerToken. */
export function verifySessionProvenanceTokens(input: {
  sessionId: string
  callerToken?: string
  spawnToken?: string
  expectedSpawnToken?: string | null
}): string | null {
  if (!verifySessionCallerToken(input.sessionId, input.callerToken)) {
    return 'Session caller token is missing or does not match the live session process.'
  }
  if (input.spawnToken !== undefined) {
    if (!input.expectedSpawnToken || !safeTokenEqual(input.spawnToken, input.expectedSpawnToken)) {
      return 'Session spawn token does not match the live session owner process.'
    }
  }
  return null
}

export function revokeSessionCallerToken(sessionId: string): void {
  issuedTokensBySession.delete(sessionId)
}

export function clearSessionCallerTokensForTests(): void {
  issuedTokensBySession.clear()
}
