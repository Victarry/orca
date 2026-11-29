import { useMemo } from 'react'
import { useAppStore } from '../../index'
import {
  filterUnassignedSessionIds,
  getSessionSectionId
} from '../../../../../shared/sidebar-sections/session-section-selectors'

export function useHasSidebarSessionSections(): boolean {
  return useAppStore((s) => s.sidebarSessionSections.sections.length > 0)
}

export function useSessionSectionId(sessionId: string | null): string | null {
  return useAppStore((s) =>
    sessionId ? getSessionSectionId(s.sidebarSessionSections, sessionId) : null
  )
}

export function useUnassignedSessionRootKeys(roots: readonly string[]): readonly string[] {
  const sidebarSessionSections = useAppStore((s) => s.sidebarSessionSections)
  return useMemo(
    () => filterUnassignedSessionIds(sidebarSessionSections, roots),
    [sidebarSessionSections, roots]
  )
}
