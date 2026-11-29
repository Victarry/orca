import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import {
  createSessionSection,
  deleteSessionSection,
  moveSessionSectionByDelta,
  moveSessionSectionToIndex,
  renameSessionSection,
  toggleSessionSectionCollapsed
} from '../../../../../shared/sidebar-sections/session-section-mutations'
import {
  assignSessionsToSection,
  assignSessionToSection,
  removeSessionFromSection,
  removeSessionsFromSections,
  reorderSessionInSection
} from '../../../../../shared/sidebar-sections/session-section-assignments'
import { EMPTY_SIDEBAR_SESSION_SECTIONS } from '../../../../../shared/sidebar-sections/session-section-normalization'
import type { SidebarSessionSectionsState } from '../../../../../shared/sidebar-sections/session-section-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { SidebarSectionsSlice } from './sidebar-sections-slice-contract'

function nextSectionId(): string {
  return `sec-${createNonSecureContextUuid()}`
}

function persistSidebarSessionSections(sidebarSessionSections: SidebarSessionSectionsState): void {
  window.api?.ui?.set?.({ sidebarSessionSections }).catch(console.error)
}

export const createSidebarSectionsSlice: StateCreator<AppState, [], [], SidebarSectionsSlice> = (
  set,
  get
) => {
  const commit = (
    transform: (current: SidebarSessionSectionsState) => SidebarSessionSectionsState
  ): void => {
    const current = get().sidebarSessionSections
    const next = transform(current)
    if (next === current) {
      return
    }
    set({ sidebarSessionSections: next })
    persistSidebarSessionSections(next)
  }

  return {
    sidebarSessionSections: EMPTY_SIDEBAR_SESSION_SECTIONS,
    sidebarSessionSectionDialog: null,
    openSidebarSessionSectionDialog: (request) => set({ sidebarSessionSectionDialog: request }),
    closeSidebarSessionSectionDialog: () => set({ sidebarSessionSectionDialog: null }),
    createSidebarSessionSection: (name, initialSessionIds) => {
      const current = get().sidebarSessionSections
      const created = createSessionSection(current, {
        id: nextSectionId(),
        name,
        initialSessionIds
      })
      if (!created) {
        return null
      }
      set({ sidebarSessionSections: created.state })
      persistSidebarSessionSections(created.state)
      return created.section
    },
    renameSidebarSessionSection: (sectionId, name) =>
      commit((current) => renameSessionSection(current, sectionId, name)),
    deleteSidebarSessionSection: (sectionId) =>
      commit((current) => deleteSessionSection(current, sectionId)),
    toggleSidebarSessionSectionCollapsed: (sectionId) =>
      commit((current) => toggleSessionSectionCollapsed(current, sectionId)),
    moveSidebarSessionSection: (sectionId, targetIndex) =>
      commit((current) => moveSessionSectionToIndex(current, sectionId, targetIndex)),
    moveSidebarSessionSectionByDelta: (sectionId, delta) =>
      commit((current) => moveSessionSectionByDelta(current, sectionId, delta)),
    assignSessionToSidebarSection: (sessionId, sectionId, targetIndex) =>
      commit((current) => assignSessionToSection(current, sessionId, sectionId, targetIndex)),
    assignSessionsToSidebarSection: (sessionIds, sectionId) =>
      commit((current) => assignSessionsToSection(current, sessionIds, sectionId)),
    removeSessionFromSidebarSection: (sessionId) =>
      commit((current) => removeSessionFromSection(current, sessionId)),
    removeSessionsFromSidebarSections: (sessionIds) =>
      commit((current) => removeSessionsFromSections(current, sessionIds)),
    reorderSessionInSidebarSection: (sectionId, sessionId, targetIndex) =>
      commit((current) => reorderSessionInSection(current, sectionId, sessionId, targetIndex))
  }
}
