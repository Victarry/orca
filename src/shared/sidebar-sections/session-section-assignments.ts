import { MAX_SESSIONS_PER_SECTION, sanitizeSessionId } from './session-section-normalization'
import type { SessionSection, SidebarSessionSectionsState } from './session-section-types'

function clampInsertIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) {
    return length
  }
  return Math.max(0, Math.min(length, Math.trunc(index)))
}

export function stripSessionIdsFromSections(
  sections: readonly SessionSection[],
  toRemove: ReadonlySet<string>
): SessionSection[] | null {
  let changed = false
  const next = sections.map((section) => {
    const filtered = section.sessionIds.filter((id) => !toRemove.has(id))
    if (filtered.length === section.sessionIds.length) {
      return section
    }
    changed = true
    return { ...section, sessionIds: filtered }
  })
  return changed ? next : null
}

export function assignSessionToSection(
  state: SidebarSessionSectionsState,
  rawSessionId: string,
  targetSectionId: string,
  targetIndex?: number
): SidebarSessionSectionsState {
  const sessionId = sanitizeSessionId(rawSessionId)
  if (!sessionId) {
    return state
  }
  const targetSectionIndex = state.sections.findIndex((section) => section.id === targetSectionId)
  if (targetSectionIndex === -1) {
    return state
  }

  const targetSection = state.sections[targetSectionIndex]
  const existingIndex = targetSection.sessionIds.indexOf(sessionId)
  if (existingIndex !== -1 && targetIndex === undefined) {
    return state
  }

  const stripped =
    stripSessionIdsFromSections(state.sections, new Set([sessionId])) ?? state.sections
  const nextTarget = stripped[targetSectionIndex]
  if (nextTarget.sessionIds.length >= MAX_SESSIONS_PER_SECTION) {
    return state
  }
  const nextSessionIds = nextTarget.sessionIds.slice()
  const insertAt =
    targetIndex === undefined
      ? nextSessionIds.length
      : clampInsertIndex(targetIndex, nextSessionIds.length)
  nextSessionIds.splice(insertAt, 0, sessionId)

  if (
    existingIndex !== -1 &&
    nextSessionIds.length === targetSection.sessionIds.length &&
    nextSessionIds.every((id, index) => id === targetSection.sessionIds[index])
  ) {
    return state
  }

  const sections = stripped.slice()
  sections[targetSectionIndex] = { ...nextTarget, sessionIds: nextSessionIds }
  return { sections }
}

export function assignSessionsToSection(
  state: SidebarSessionSectionsState,
  rawSessionIds: readonly string[],
  targetSectionId: string
): SidebarSessionSectionsState {
  const targetSectionIndex = state.sections.findIndex((section) => section.id === targetSectionId)
  if (targetSectionIndex === -1) {
    return state
  }
  const validIds: string[] = []
  const validSet = new Set<string>()
  for (const rawId of rawSessionIds) {
    const id = sanitizeSessionId(rawId)
    if (!id || validSet.has(id)) {
      continue
    }
    validSet.add(id)
    validIds.push(id)
  }
  if (validIds.length === 0) {
    return state
  }

  let nextState = state
  for (const sessionId of validIds) {
    nextState = assignSessionToSection(nextState, sessionId, targetSectionId)
  }
  return nextState
}

export function removeSessionFromSection(
  state: SidebarSessionSectionsState,
  rawSessionId: string
): SidebarSessionSectionsState {
  const sessionId = sanitizeSessionId(rawSessionId)
  if (!sessionId) {
    return state
  }
  const stripped = stripSessionIdsFromSections(state.sections, new Set([sessionId]))
  return stripped ? { sections: stripped } : state
}

export function removeSessionsFromSections(
  state: SidebarSessionSectionsState,
  rawSessionIds: readonly string[]
): SidebarSessionSectionsState {
  const toRemove = new Set<string>()
  for (const rawId of rawSessionIds) {
    const id = sanitizeSessionId(rawId)
    if (id) {
      toRemove.add(id)
    }
  }
  if (toRemove.size === 0) {
    return state
  }
  const stripped = stripSessionIdsFromSections(state.sections, toRemove)
  return stripped ? { sections: stripped } : state
}

export function reorderSessionInSection(
  state: SidebarSessionSectionsState,
  sectionId: string,
  sessionId: string,
  targetIndex: number
): SidebarSessionSectionsState {
  const section = state.sections.find((candidate) => candidate.id === sectionId)
  if (!section || !section.sessionIds.includes(sessionId)) {
    return state
  }
  return assignSessionToSection(state, sessionId, sectionId, targetIndex)
}
