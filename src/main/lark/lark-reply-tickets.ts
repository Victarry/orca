// Short-lived frozen turn/destination tickets for two-phase `orca bot reply --file` on Lark turns.
import { randomUUID } from 'node:crypto'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { sameSession } from '../bots/bot-turn-for'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import {
  extractLarkExternalIdFromOpener,
  type ResolvedLarkDestination
} from './lark-proactive-target'

const MAX_TICKETS = 256
export const LARK_REPLY_TICKET_TTL_MS = 60_000

export type LarkPublishedWorkSnapshot = {
  activeTurn?: { turnId?: string | null } | null
  activeTurnOpener?: { itemId?: string | null; body: AgentJournalItemBody } | null
}

export type LarkAuthoritativeTurnSnapshot = {
  isLive: boolean
  activeTurnId?: string | null
  openerItemId?: string | null
  externalId?: string | null
}

export type FrozenLarkReplyTicket = {
  ticket: string
  sessionId: string
  botId: string
  botName: string
  appId: string
  externalId: string
  destination: ResolvedLarkDestination
  place: string
  replyId: string
  isHomeChat: boolean
  activeTurnId: string | null
  openerItemId: string | null
  seamTurnId: number | null
  expiresAt: number
}

const tickets = new Map<string, FrozenLarkReplyTicket>()

function pruneExpired(now: number): void {
  for (const [id, entry] of tickets) {
    if (now > entry.expiresAt) {
      tickets.delete(id)
    }
  }
}

export function issueLarkReplyTicket(
  input: Omit<FrozenLarkReplyTicket, 'ticket' | 'expiresAt'> & {
    now?: number
    ttlMs?: number
  }
): FrozenLarkReplyTicket {
  const now = input.now ?? Date.now()
  pruneExpired(now)
  while (tickets.size >= MAX_TICKETS) {
    const oldest = tickets.keys().next().value
    if (oldest === undefined) {
      break
    }
    tickets.delete(oldest)
  }
  const entry: FrozenLarkReplyTicket = {
    ticket: randomUUID(),
    sessionId: input.sessionId,
    botId: input.botId,
    botName: input.botName,
    appId: input.appId,
    externalId: input.externalId,
    destination: input.destination,
    place: input.place,
    replyId: input.replyId,
    isHomeChat: input.isHomeChat,
    activeTurnId: input.activeTurnId,
    openerItemId: input.openerItemId,
    seamTurnId: input.seamTurnId,
    expiresAt: now + (input.ttlMs ?? LARK_REPLY_TICKET_TTL_MS)
  }
  tickets.set(entry.ticket, entry)
  return entry
}

/**
 * Validates session match, expiry, and POSITIVELY proves the original active turn/conversation
 * is still current. Missing snapshots, ended turns, or closed sessions fail closed.
 */
export function validateLarkReplyTicket(input: {
  ticketId: string
  verifiedSessionId: string
  replyId: string
  currentWork: LarkPublishedWorkSnapshot | undefined
  currentTarget: ReplyTarget | null
  authoritativeTurn?: LarkAuthoritativeTurnSnapshot | null
  now?: number
}): FrozenLarkReplyTicket {
  const now = input.now ?? Date.now()
  pruneExpired(now)
  const entry = tickets.get(input.ticketId)
  if (!entry) {
    throw new Error('Feishu / Lark reply ticket is invalid, already used, or expired.')
  }
  if (!sameSession(entry.sessionId, input.verifiedSessionId)) {
    throw new Error('Feishu / Lark reply ticket belongs to a different session.')
  }
  if (entry.replyId !== input.replyId) {
    throw new Error('Feishu / Lark reply ticket does not match this replyId.')
  }
  const switched = (): never => {
    tickets.delete(entry.ticket)
    throw new Error(
      'Active turn or conversation changed or ended before the Feishu / Lark file reply was sent; refusing to deliver.'
    )
  }

  const work = input.currentWork
  const auth = input.authoritativeTurn?.isLive ? input.authoritativeTurn : null

  if (entry.activeTurnId !== null) {
    const currentTurnId =
      work !== undefined ? (work.activeTurn?.turnId ?? null) : (auth?.activeTurnId ?? null)
    if (currentTurnId !== entry.activeTurnId) {
      switched()
    }
  }
  if (entry.openerItemId !== null) {
    const currentOpenerId =
      work !== undefined ? (work.activeTurnOpener?.itemId ?? null) : (auth?.openerItemId ?? null)
    if (currentOpenerId !== entry.openerItemId) {
      switched()
    }
  }
  if (entry.isHomeChat) {
    const currentExternalId =
      work !== undefined
        ? work.activeTurnOpener
          ? extractLarkExternalIdFromOpener(work.activeTurnOpener.body)
          : null
        : (auth?.externalId ?? null)
    if (currentExternalId !== entry.externalId) {
      switched()
    }
  }
  if (entry.seamTurnId !== null) {
    if (!input.currentTarget || input.currentTarget.turnId !== entry.seamTurnId) {
      switched()
    }
  }
  if (!entry.isHomeChat) {
    if (
      !input.currentTarget ||
      input.currentTarget.key.source !== 'lark' ||
      input.currentTarget.key.externalId !== entry.externalId
    ) {
      switched()
    }
  }
  const hasAnyLiveTurnProof =
    Boolean(work?.activeTurn?.turnId) ||
    (input.currentTarget !== null && input.currentTarget.turnId !== null) ||
    auth !== null
  if (!hasAnyLiveTurnProof) {
    switched()
  }
  return entry
}

export function retireLarkReplyTicket(ticketId: string): void {
  tickets.delete(ticketId)
}

export function clearLarkReplyTicketsForTests(): void {
  tickets.clear()
}
