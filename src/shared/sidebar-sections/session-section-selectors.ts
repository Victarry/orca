import type { SessionSection, SidebarSessionSectionsState } from './session-section-types'

const EMPTY_SECTION_ID_BY_SESSION_ID: ReadonlyMap<string, string> = new Map()
const indexBySectionsRef = new WeakMap<readonly SessionSection[], ReadonlyMap<string, string>>()

export function buildSectionIdBySessionId(
  state: SidebarSessionSectionsState
): ReadonlyMap<string, string> {
  if (state.sections.length === 0) {
    return EMPTY_SECTION_ID_BY_SESSION_ID
  }
  const cached = indexBySectionsRef.get(state.sections)
  if (cached) {
    return cached
  }
  const index = new Map<string, string>()
  for (const section of state.sections) {
    for (const sessionId of section.sessionIds) {
      if (!index.has(sessionId)) {
        index.set(sessionId, section.id)
      }
    }
  }
  indexBySectionsRef.set(state.sections, index)
  return index
}

export function getSessionSectionId(
  state: SidebarSessionSectionsState,
  sessionId: string
): string | null {
  return buildSectionIdBySessionId(state).get(sessionId) ?? null
}

export function isSessionAssignedToSection(
  state: SidebarSessionSectionsState,
  sessionId: string
): boolean {
  return buildSectionIdBySessionId(state).has(sessionId)
}

/** Return the original array identity when none of the IDs are assigned to a section. */
export function filterUnassignedSessionIds(
  state: SidebarSessionSectionsState,
  sessionIds: readonly string[]
): readonly string[] {
  if (state.sections.length === 0 || sessionIds.length === 0) {
    return sessionIds
  }
  const assigned = buildSectionIdBySessionId(state)
  if (assigned.size === 0) {
    return sessionIds
  }
  let anyAssigned = false
  for (const id of sessionIds) {
    if (assigned.has(id)) {
      anyAssigned = true
      break
    }
  }
  if (!anyAssigned) {
    return sessionIds
  }
  return sessionIds.filter((id) => !assigned.has(id))
}

/** Project only currently resolvable sessions without dropping offline or closed IDs from state. */
export function resolveSectionVisibleSessions<T>(
  section: SessionSection,
  resolveSession: (sessionId: string) => T | null | undefined
): T[] {
  const visible: T[] = []
  for (const sessionId of section.sessionIds) {
    const resolved = resolveSession(sessionId)
    if (resolved !== null && resolved !== undefined) {
      visible.push(resolved)
    }
  }
  return visible
}
