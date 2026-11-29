import type {
  SessionSection,
  SidebarSessionSectionsState
} from '../../../../../shared/sidebar-sections/session-section-types'

export type SidebarSessionSectionDialogRequest =
  | { mode: 'create'; pendingSessionIds?: readonly string[] }
  | { mode: 'rename'; sectionId: string }
  | { mode: 'delete'; sectionId: string }

export type SidebarSectionsSlice = {
  sidebarSessionSections: SidebarSessionSectionsState
  sidebarSessionSectionDialog: SidebarSessionSectionDialogRequest | null
  openSidebarSessionSectionDialog: (request: SidebarSessionSectionDialogRequest) => void
  closeSidebarSessionSectionDialog: () => void
  createSidebarSessionSection: (
    name: string,
    initialSessionIds?: readonly string[]
  ) => SessionSection | null
  renameSidebarSessionSection: (sectionId: string, name: string) => void
  deleteSidebarSessionSection: (sectionId: string) => void
  toggleSidebarSessionSectionCollapsed: (sectionId: string) => void
  moveSidebarSessionSection: (sectionId: string, targetIndex: number) => void
  moveSidebarSessionSectionByDelta: (sectionId: string, delta: -1 | 1) => void
  assignSessionToSidebarSection: (
    sessionId: string,
    sectionId: string,
    targetIndex?: number
  ) => void
  assignSessionsToSidebarSection: (sessionIds: readonly string[], sectionId: string) => void
  removeSessionFromSidebarSection: (sessionId: string) => void
  removeSessionsFromSidebarSections: (sessionIds: readonly string[]) => void
  reorderSessionInSidebarSection: (
    sectionId: string,
    sessionId: string,
    targetIndex: number
  ) => void
}
