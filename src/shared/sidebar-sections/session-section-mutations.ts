import {
  EMPTY_SIDEBAR_SESSION_SECTIONS,
  MAX_SESSION_SECTIONS,
  MAX_SESSIONS_PER_SECTION,
  sanitizeSessionId,
  sanitizeSessionSectionId,
  sanitizeSessionSectionName
} from './session-section-normalization'
import { stripSessionIdsFromSections } from './session-section-assignments'
import type { SessionSection, SidebarSessionSectionsState } from './session-section-types'

function clampIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) {
    return length
  }
  return Math.max(0, Math.min(length, Math.trunc(index)))
}

export function createSessionSection(
  state: SidebarSessionSectionsState,
  args: {
    id: string
    name: string
    initialSessionIds?: readonly string[]
  }
): { state: SidebarSessionSectionsState; section: SessionSection } | null {
  if (state.sections.length >= MAX_SESSION_SECTIONS) {
    return null
  }
  const id = sanitizeSessionSectionId(args.id)
  const name = sanitizeSessionSectionName(args.name)
  if (!id || !name || state.sections.some((section) => section.id === id)) {
    return null
  }

  const initialIds: string[] = []
  const initialSet = new Set<string>()
  for (const rawId of args.initialSessionIds ?? []) {
    if (initialIds.length >= MAX_SESSIONS_PER_SECTION) {
      break
    }
    const sessionId = sanitizeSessionId(rawId)
    if (!sessionId || initialSet.has(sessionId)) {
      continue
    }
    initialSet.add(sessionId)
    initialIds.push(sessionId)
  }

  const baseSections =
    initialSet.size > 0
      ? (stripSessionIdsFromSections(state.sections, initialSet) ?? state.sections)
      : state.sections
  const section: SessionSection = {
    id,
    name,
    sessionIds: initialIds
  }
  return {
    state: { sections: [...baseSections, section] },
    section
  }
}

export function renameSessionSection(
  state: SidebarSessionSectionsState,
  sectionId: string,
  rawName: string
): SidebarSessionSectionsState {
  const name = sanitizeSessionSectionName(rawName)
  if (!name) {
    return state
  }
  const index = state.sections.findIndex((section) => section.id === sectionId)
  if (index === -1 || state.sections[index].name === name) {
    return state
  }
  const sections = state.sections.slice()
  sections[index] = { ...sections[index], name }
  return { sections }
}

/** Delete a section without affecting any session tabs or runtimes; sessions become unassigned. */
export function deleteSessionSection(
  state: SidebarSessionSectionsState,
  sectionId: string
): SidebarSessionSectionsState {
  const next = state.sections.filter((section) => section.id !== sectionId)
  if (next.length === state.sections.length) {
    return state
  }
  return next.length > 0 ? { sections: next } : EMPTY_SIDEBAR_SESSION_SECTIONS
}

export function setSessionSectionCollapsed(
  state: SidebarSessionSectionsState,
  sectionId: string,
  collapsed: boolean
): SidebarSessionSectionsState {
  const index = state.sections.findIndex((section) => section.id === sectionId)
  if (index === -1) {
    return state
  }
  const current = state.sections[index]
  if (Boolean(current.collapsed) === collapsed) {
    return state
  }
  const sections = state.sections.slice()
  const { collapsed: _previous, ...rest } = current
  sections[index] = collapsed ? { ...rest, collapsed: true } : rest
  return { sections }
}

export function toggleSessionSectionCollapsed(
  state: SidebarSessionSectionsState,
  sectionId: string
): SidebarSessionSectionsState {
  const current = state.sections.find((section) => section.id === sectionId)
  if (!current) {
    return state
  }
  return setSessionSectionCollapsed(state, sectionId, !current.collapsed)
}

export function moveSessionSectionToIndex(
  state: SidebarSessionSectionsState,
  sectionId: string,
  targetIndex: number
): SidebarSessionSectionsState {
  const fromIndex = state.sections.findIndex((section) => section.id === sectionId)
  if (fromIndex === -1) {
    return state
  }
  const clamped = clampIndex(targetIndex, state.sections.length - 1)
  if (fromIndex === clamped) {
    return state
  }
  const sections = state.sections.slice()
  const [moved] = sections.splice(fromIndex, 1)
  sections.splice(clamped, 0, moved)
  return { sections }
}

export function moveSessionSectionByDelta(
  state: SidebarSessionSectionsState,
  sectionId: string,
  delta: -1 | 1
): SidebarSessionSectionsState {
  const fromIndex = state.sections.findIndex((section) => section.id === sectionId)
  if (fromIndex === -1) {
    return state
  }
  return moveSessionSectionToIndex(state, sectionId, fromIndex + delta)
}

export function reorderSessionSections(
  state: SidebarSessionSectionsState,
  orderedSectionIds: readonly string[]
): SidebarSessionSectionsState {
  if (state.sections.length <= 1) {
    return state
  }
  const byId = new Map(state.sections.map((section) => [section.id, section]))
  const next: SessionSection[] = []
  const seen = new Set<string>()
  for (const id of orderedSectionIds) {
    const section = byId.get(id)
    if (section && !seen.has(id)) {
      seen.add(id)
      next.push(section)
    }
  }
  for (const section of state.sections) {
    if (!seen.has(section.id)) {
      next.push(section)
    }
  }
  const unchanged = next.every((section, index) => section.id === state.sections[index].id)
  return unchanged ? state : { sections: next }
}
