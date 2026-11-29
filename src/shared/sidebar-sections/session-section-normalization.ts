import type { SessionSection, SidebarSessionSectionsState } from './session-section-types'

export const MAX_SESSION_SECTION_NAME_LENGTH = 80
export const MAX_SESSION_SECTIONS = 100
export const MAX_SESSIONS_PER_SECTION = 500
export const MAX_SESSION_ID_LENGTH = 512

export const EMPTY_SIDEBAR_SESSION_SECTIONS: SidebarSessionSectionsState = {
  sections: []
}

export function sanitizeSessionSectionName(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, MAX_SESSION_SECTION_NAME_LENGTH)
}

export function sanitizeSessionSectionId(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128) {
    return null
  }
  return trimmed
}

export function sanitizeSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_SESSION_ID_LENGTH) {
    return null
  }
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Normalize persisted section state without pruning unknown or offline session IDs. */
export function normalizeSidebarSessionSections(raw: unknown): SidebarSessionSectionsState {
  if (!isRecord(raw)) {
    return EMPTY_SIDEBAR_SESSION_SECTIONS
  }
  const rawSections = raw.sections
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    return EMPTY_SIDEBAR_SESSION_SECTIONS
  }

  const seenSectionIds = new Set<string>()
  const seenSessionIds = new Set<string>()
  const sections: SessionSection[] = []

  for (const item of rawSections) {
    if (sections.length >= MAX_SESSION_SECTIONS) {
      break
    }
    if (!isRecord(item)) {
      continue
    }
    const id = sanitizeSessionSectionId(item.id)
    if (!id || seenSectionIds.has(id)) {
      continue
    }
    const name = typeof item.name === 'string' ? sanitizeSessionSectionName(item.name) : ''
    if (!name) {
      continue
    }
    seenSectionIds.add(id)

    const sessionIds: string[] = []
    if (Array.isArray(item.sessionIds)) {
      for (const rawSessionId of item.sessionIds) {
        if (sessionIds.length >= MAX_SESSIONS_PER_SECTION) {
          break
        }
        const sessionId = sanitizeSessionId(rawSessionId)
        if (!sessionId || seenSessionIds.has(sessionId)) {
          continue
        }
        seenSessionIds.add(sessionId)
        sessionIds.push(sessionId)
      }
    }

    sections.push({
      id,
      name,
      ...(item.collapsed === true ? { collapsed: true } : {}),
      sessionIds
    })
  }

  return sections.length > 0 ? { sections } : EMPTY_SIDEBAR_SESSION_SECTIONS
}

export function areSidebarSessionSectionsEqual(
  left: SidebarSessionSectionsState,
  right: SidebarSessionSectionsState
): boolean {
  if (left === right) {
    return true
  }
  if (left.sections.length !== right.sections.length) {
    return false
  }
  for (let i = 0; i < left.sections.length; i += 1) {
    const a = left.sections[i]
    const b = right.sections[i]
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      Boolean(a.collapsed) !== Boolean(b.collapsed) ||
      a.sessionIds.length !== b.sessionIds.length
    ) {
      return false
    }
    for (let j = 0; j < a.sessionIds.length; j += 1) {
      if (a.sessionIds[j] !== b.sessionIds[j]) {
        return false
      }
    }
  }
  return true
}
